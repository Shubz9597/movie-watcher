package catalog

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Credit is one person on a title: an actor (with the character) or a
// director, writer or creator. ID opens the person's page.
type Credit struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Character string `json:"character,omitempty"`
	Photo     string `json:"photo,omitempty"`
}

// Person is an actor or film-maker; Titles is their work, best known first
// (only on the person's own page).
type Person struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Photo     string `json:"photo,omitempty"`
	KnownFor  string `json:"knownFor,omitempty"` // "Acting", "Directing", ...
	Biography string `json:"biography,omitempty"`
	// TMDb popularity (search only): stars score 3 and up.
	Popularity float64 `json:"popularity,omitempty"`
	Titles     []Title `json:"titles,omitempty"`
}

// PeopleProvider looks up people by name and by id.
type PeopleProvider interface {
	Provider
	SearchPeople(ctx context.Context, query string) ([]Person, error)
	Person(ctx context.Context, id string) (Person, error)
}

const (
	maxCast         = 20
	maxPeople       = 6
	maxPersonTitles = 80
	// A person is worth offering in search when something they are known for
	// has at least this many TMDb votes.
	notableVotes = 200
	// TMDb popularity a one-word search needs: actors people look for score
	// above 1, strangers who share a title's name ("dune") below 0.5.
	popularPerson = 0.75
	// Fewer episodes than this is a guest spot: listed after real roles.
	guestEpisodes = 3
)

// peopleCache names people lookups in the cache and failure records. It is
// not "tmdb": a failed person search must never pause TMDb for title pages.
const peopleCache = "tmdb-people"

var personIDPattern = regexp.MustCompile(`^[1-9][0-9]{0,11}$`)

func (s *Service) people() PeopleProvider {
	for _, provider := range s.providers {
		if source, ok := provider.(PeopleProvider); ok {
			return source
		}
	}
	return nil
}

// SearchPeople finds people by name.
func (s *Service) SearchPeople(ctx context.Context, query string) ([]Person, error) {
	source := s.people()
	if source == nil {
		return nil, errProviderUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, s.options.RequestTimeout)
	defer cancel()
	key := "search:" + strings.ToLower(strings.Join(strings.Fields(query), " "))
	reply := s.fetchCached(ctx, peopleCache, key, func(callCtx context.Context) (any, error) {
		return source.SearchPeople(callCtx, query)
	})
	people, _ := reply.value.([]Person)
	return people, reply.err
}

// Person resolves one person with their titles. ErrNotFound: no such person.
func (s *Service) Person(ctx context.Context, id string) (Person, error) {
	if !personIDPattern.MatchString(id) {
		return Person{}, ErrNotFound
	}
	source := s.people()
	if source == nil {
		return Person{}, errProviderUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, s.options.RequestTimeout)
	defer cancel()
	reply := s.fetchCached(ctx, peopleCache, "person:"+id, func(callCtx context.Context) (any, error) {
		return source.Person(callCtx, id)
	})
	person, ok := reply.value.(Person)
	if reply.err != nil {
		return Person{}, reply.err
	}
	if !ok {
		return Person{}, errors.New("catalog: unexpected person reply")
	}
	// The list is shared with the cache: mark anime on a copy.
	person.Titles = s.markAnime(slices.Clone(person.Titles))
	return person, nil
}

// ---- TMDb ----

func tmdbPhoto(path string) string {
	if path == "" {
		return ""
	}
	return "https://image.tmdb.org/t/p/w185" + path
}

type tmdbCredits struct {
	Cast []struct {
		ID          int64  `json:"id"`
		Name        string `json:"name"`
		Character   string `json:"character"`
		ProfilePath string `json:"profile_path"`
		// Shows (aggregate_credits): one entry per character played.
		Roles []struct {
			Character string `json:"character"`
		} `json:"roles"`
	} `json:"cast"`
	Crew []struct {
		ID   int64  `json:"id"`
		Name string `json:"name"`
		Job  string `json:"job"`
	} `json:"crew"`
}

type tmdbVideo struct {
	Site     string `json:"site"`
	Type     string `json:"type"`
	Key      string `json:"key"`
	Official bool   `json:"official"`
	Language string `json:"iso_639_1"`
}

func (c tmdbCredits) cast() []Credit {
	var cast []Credit
	for _, member := range c.Cast {
		if len(cast) == maxCast {
			break
		}
		if member.ID == 0 || member.Name == "" {
			continue
		}
		character := member.Character
		if character == "" && len(member.Roles) > 0 {
			character = member.Roles[0].Character
		}
		cast = append(cast, Credit{ID: member.ID, Name: member.Name, Character: character, Photo: tmdbPhoto(member.ProfilePath)})
	}
	return cast
}

func (c tmdbCredits) crew(jobs ...string) []Credit {
	var crew []Credit
	for _, member := range c.Crew {
		if member.ID == 0 || member.Name == "" || !slices.Contains(jobs, member.Job) ||
			slices.ContainsFunc(crew, func(known Credit) bool { return known.ID == member.ID }) {
			continue
		}
		crew = append(crew, Credit{ID: member.ID, Name: member.Name})
	}
	return crew
}

// tmdbTrailer picks the YouTube key to open: a trailer before a teaser, then
// English, then an official upload. Other clips are not trailers.
func tmdbTrailer(videos []tmdbVideo) string {
	best, bestScore := "", 0
	for _, video := range videos {
		if !strings.EqualFold(video.Site, "YouTube") || video.Key == "" {
			continue
		}
		score := 0
		switch video.Type {
		case "Trailer":
			score = 8
		case "Teaser":
			score = 4
		default:
			continue
		}
		if video.Language == "en" {
			score += 2
		}
		if video.Official {
			score++
		}
		if score > bestScore {
			best, bestScore = video.Key, score
		}
	}
	return best
}

type tmdbPersonSearchResponse struct {
	Results []struct {
		ID                 int64   `json:"id"`
		Name               string  `json:"name"`
		ProfilePath        string  `json:"profile_path"`
		KnownForDepartment string  `json:"known_for_department"`
		Popularity         float64 `json:"popularity"`
		KnownFor           []struct {
			VoteCount int `json:"vote_count"`
		} `json:"known_for"`
	} `json:"results"`
}

// SearchPeople returns the notable people whose name matches every word typed
// ("florence pu" finds Florence Pugh), in TMDb's order. One word is often a
// title ("dune"), so it finds only popular people; a fuller name finds the
// less known too.
func (p *TMDb) SearchPeople(ctx context.Context, query string) ([]Person, error) {
	if !p.configured {
		return nil, errProviderUnavailable
	}
	var payload tmdbPersonSearchResponse
	endpoint := p.endpoint("/3/search/person", map[string]string{"query": query, "include_adult": "false"})
	if err := fetchJSON(ctx, p.http, endpoint, &payload); err != nil {
		return nil, err
	}
	words := strings.Fields(NormalizeTitle(query))
	people := []Person{}
	for _, result := range payload.Results {
		if len(people) == maxPeople {
			break
		}
		notable := false
		for _, work := range result.KnownFor {
			notable = notable || work.VoteCount >= notableVotes
		}
		if len(words) < 2 && result.Popularity < popularPerson {
			notable = false
		}
		if !notable || !nameMatches(result.Name, words) {
			continue
		}
		people = append(people, Person{ID: result.ID, Name: result.Name, Photo: tmdbPhoto(result.ProfilePath), KnownFor: result.KnownForDepartment, Popularity: result.Popularity})
	}
	return people, nil
}

// nameMatches: every word typed starts a word of the name.
func nameMatches(name string, words []string) bool {
	parts := strings.Fields(NormalizeTitle(name))
	for _, word := range words {
		if !slices.ContainsFunc(parts, func(part string) bool { return strings.HasPrefix(part, word) }) {
			return false
		}
	}
	return len(words) > 0
}

type tmdbPersonCredit struct {
	ID               int64  `json:"id"`
	MediaType        string `json:"media_type"`
	Title            string `json:"title"`
	Name             string `json:"name"`
	OriginalTitle    string `json:"original_title"`
	OriginalName     string `json:"original_name"`
	ReleaseDate      string `json:"release_date"`
	FirstAirDate     string `json:"first_air_date"`
	Overview         string `json:"overview"`
	PosterPath       string `json:"poster_path"`
	BackdropPath     string `json:"backdrop_path"`
	OriginalLanguage string `json:"original_language"`
	GenreIDs         []int  `json:"genre_ids"`
	Adult            bool   `json:"adult"`
	VoteCount        int    `json:"vote_count"`
	Character        string `json:"character"`
	EpisodeCount     int    `json:"episode_count"`
	Job              string `json:"job"`
}

type tmdbPersonResponse struct {
	ID                 int64  `json:"id"`
	Name               string `json:"name"`
	ProfilePath        string `json:"profile_path"`
	KnownForDepartment string `json:"known_for_department"`
	Biography          string `json:"biography"`
	CombinedCredits    struct {
		Cast []tmdbPersonCredit `json:"cast"`
		Crew []tmdbPersonCredit `json:"crew"`
	} `json:"combined_credits"`
}

// Talk shows, news and reality: an appearance, not a role.
var appearanceGenres = []int{10767, 10763, 10764}

func (c tmdbPersonCredit) appearance() bool {
	character := strings.ToLower(c.Character)
	for _, self := range []string{"self", "himself", "herself", "themselves"} {
		if strings.HasPrefix(character, self) {
			return true
		}
	}
	return slices.ContainsFunc(c.GenreIDs, func(genre int) bool { return slices.Contains(appearanceGenres, genre) })
}

func (c tmdbPersonCredit) guest() bool {
	return c.MediaType == "tv" && c.EpisodeCount > 0 && c.EpisodeCount < guestEpisodes
}

// Person returns someone's films and shows: roles, and what they directed or
// created. Best known first; guest spots in shows come after.
func (p *TMDb) Person(ctx context.Context, id string) (Person, error) {
	if !p.configured {
		return Person{}, errProviderUnavailable
	}
	var payload tmdbPersonResponse
	endpoint := p.endpoint("/3/person/"+id, map[string]string{"append_to_response": "combined_credits"})
	if err := fetchJSON(ctx, p.http, endpoint, &payload); err != nil {
		return Person{}, err
	}
	credits := []tmdbPersonCredit{}
	add := func(credit tmdbPersonCredit) {
		if credit.Adult || (credit.MediaType != "movie" && credit.MediaType != "tv") || credit.appearance() {
			return
		}
		for i, known := range credits {
			if known.MediaType == credit.MediaType && known.ID == credit.ID {
				// Listed once; a regular role outweighs a guest spot.
				if known.guest() && !credit.guest() {
					credits[i] = credit
				}
				return
			}
		}
		credits = append(credits, credit)
	}
	for _, credit := range payload.CombinedCredits.Cast {
		add(credit)
	}
	for _, credit := range payload.CombinedCredits.Crew {
		if credit.Job == "Director" || credit.Job == "Creator" {
			add(credit)
		}
	}
	slices.SortStableFunc(credits, func(a, b tmdbPersonCredit) int {
		if a.guest() != b.guest() {
			if a.guest() {
				return 1
			}
			return -1
		}
		return b.VoteCount - a.VoteCount
	})
	person := Person{ID: payload.ID, Name: payload.Name, Photo: tmdbPhoto(payload.ProfilePath),
		KnownFor: payload.KnownForDepartment, Biography: strings.TrimSpace(payload.Biography)}
	if person.ID == 0 {
		person.ID, _ = strconv.ParseInt(id, 10, 64)
	}
	for _, credit := range credits[:min(len(credits), maxPersonTitles)] {
		title := p.titleFromMedia(credit.MediaType, credit.ID, credit.Title, credit.Name, credit.OriginalTitle, credit.OriginalName,
			credit.ReleaseDate, credit.FirstAirDate, credit.Overview, credit.PosterPath, credit.BackdropPath, credit.OriginalLanguage, credit.GenreIDs)
		person.Titles = append(person.Titles, title)
	}
	return person, nil
}
