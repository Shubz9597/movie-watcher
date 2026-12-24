package catalog

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func tmdbServing(t *testing.T, answer func(path, query string) (int, string)) *TMDb {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		status, body := answer(r.URL.Path, r.URL.RawQuery)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return NewTMDb(TMDbOptions{BaseURL: server.URL, APIKey: "k", HTTP: server.Client()})
}

func names(credits []Credit) string {
	var out []string
	for _, credit := range credits {
		out = append(out, credit.Name)
	}
	return strings.Join(out, ",")
}

func TestTMDbDetailCarriesPeopleAndTrailer(t *testing.T) {
	provider := tmdbServing(t, func(path, query string) (int, string) {
		if !strings.Contains(query, "videos") {
			t.Errorf("detail must append videos: %s", query)
		}
		if strings.HasPrefix(path, "/3/tv/") {
			if !strings.Contains(query, "aggregate_credits") {
				t.Errorf("a show must append aggregate_credits: %s", query)
			}
			return 200, `{"id":1396,"name":"Breaking Bad","networks":[{"name":"AMC"}],"created_by":[{"id":66633,"name":"Vince Gilligan"}],
			 "aggregate_credits":{"cast":[{"id":17419,"name":"Bryan Cranston","profile_path":"/b.jpg","roles":[{"character":"Walter White"}]}]}}`
		}
		return 200, `{"id":693134,"title":"Dune: Part Two","tagline":" Long live the fighters. ",
		 "credits":{"cast":[{"id":1190668,"name":"Timothée Chalamet","character":"Paul Atreides","profile_path":"/t.jpg"},{"id":0,"name":"Nobody"}],
		  "crew":[{"id":137427,"name":"Denis Villeneuve","job":"Director"},{"id":137427,"name":"Denis Villeneuve","job":"Screenplay"},{"id":137427,"name":"Denis Villeneuve","job":"Writer"},{"id":5,"name":"Hans Zimmer","job":"Original Music Composer"}]},
		 "videos":{"results":[{"site":"YouTube","type":"Featurette","key":"feat","iso_639_1":"en","official":true},{"site":"Vimeo","type":"Trailer","key":"vimeo","iso_639_1":"en"},
		  {"site":"YouTube","type":"Teaser","key":"teaser","iso_639_1":"en","official":true},{"site":"YouTube","type":"Trailer","key":"trailer","iso_639_1":"en","official":true}]}}`
	})
	film, err := provider.Detail(context.Background(), DetailRequest{ProviderIDs: map[string]string{"tmdb": "movie:693134"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(film.Cast) != 1 || film.Cast[0].Character != "Paul Atreides" || !strings.HasSuffix(film.Cast[0].Photo, "/w185/t.jpg") {
		t.Fatalf("cast = %+v", film.Cast)
	}
	if names(film.Directors) != "Denis Villeneuve" || names(film.Writers) != "Denis Villeneuve" {
		t.Fatalf("directors = %v writers = %v", film.Directors, film.Writers)
	}
	if film.Trailer != "trailer" || film.Tagline != "Long live the fighters." {
		t.Fatalf("trailer = %q tagline = %q", film.Trailer, film.Tagline)
	}
	show, err := provider.Detail(context.Background(), DetailRequest{ProviderIDs: map[string]string{"tmdb": "tv:1396"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(show.Cast) != 1 || show.Cast[0].Character != "Walter White" || names(show.Creators) != "Vince Gilligan" || strings.Join(show.Networks, ",") != "AMC" {
		t.Fatalf("show people = %+v %+v %v", show.Cast, show.Creators, show.Networks)
	}
}

func TestMergeKeepsPeopleFromLowerPriorityProvider(t *testing.T) {
	into := Title{Title: "Frieren", ProviderIDs: map[string]string{"anilist": "1"}}
	mergeTitle(&into, Title{Cast: []Credit{{ID: 1, Name: "A"}}, Trailer: "key", ProviderIDs: map[string]string{"tmdb": "tv:1"}})
	if len(into.Cast) != 1 || into.Trailer != "key" {
		t.Fatalf("merged = %+v", into)
	}
}

func TestSearchPeopleOffersOnlyNotableNameMatches(t *testing.T) {
	provider := tmdbServing(t, func(string, string) (int, string) {
		return 200, `{"results":[
		 {"id":1373737,"name":"Florence Pugh","profile_path":"/f.jpg","known_for_department":"Acting","popularity":5.2,"known_for":[{"vote_count":9000}]},
		 {"id":2,"name":"Florence Pugsley","known_for":[{"vote_count":3}]},
		 {"id":3,"name":"Someone Else","known_for":[{"vote_count":9000}]}]}`
	})
	people, err := provider.SearchPeople(context.Background(), "florence pu")
	if err != nil || len(people) != 1 || people[0].ID != 1373737 || people[0].KnownFor != "Acting" {
		t.Fatalf("people = %+v err = %v", people, err)
	}
	// "dune" is a film: people who merely share the word stay out.
	namesakes := tmdbServing(t, func(string, string) (int, string) {
		return 200, `{"results":[{"id":4,"name":"Nea Dune","popularity":0.5,"known_for":[{"vote_count":23974}]}]}`
	})
	if people, _ := namesakes.SearchPeople(context.Background(), "dune"); len(people) != 0 {
		t.Fatalf("one common word found %+v", people)
	}
	if people, _ := namesakes.SearchPeople(context.Background(), "nea dune"); len(people) != 1 {
		t.Fatalf("a full name found %+v", people)
	}
}

func TestPersonListsRolesBestKnownFirst(t *testing.T) {
	provider := tmdbServing(t, func(string, string) (int, string) {
		return 200, `{"id":7,"name":"P","combined_credits":{"cast":[
		 {"id":1,"media_type":"movie","title":"Small","vote_count":10,"character":"A"},
		 {"id":2,"media_type":"movie","title":"Big","vote_count":9000,"character":"B"},
		 {"id":3,"media_type":"tv","name":"Guest spot","vote_count":99999,"character":"C","episode_count":1},
		 {"id":4,"media_type":"tv","name":"Late show","vote_count":99999,"character":"Self - Guest","episode_count":9},
		 {"id":5,"media_type":"tv","name":"Talk","vote_count":99999,"character":"","genre_ids":[10767],"episode_count":9},
		 {"id":2,"media_type":"movie","title":"Big","vote_count":9000,"character":"B2"}],
		 "crew":[{"id":6,"media_type":"movie","title":"Directed","vote_count":500,"job":"Director"},{"id":8,"media_type":"movie","title":"Produced","vote_count":800,"job":"Producer"}]}}`
	})
	person, err := provider.Person(context.Background(), "7")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, title := range person.Titles {
		got = append(got, title.Title)
	}
	if strings.Join(got, ",") != "Big,Directed,Small,Guest spot" {
		t.Fatalf("titles = %v", got)
	}
	if person.Titles[0].ID != "tmdb:movie:2" {
		t.Fatalf("title id = %q, want the qualified id the app opens", person.Titles[0].ID)
	}
}

// TMDb often fails from the home line. A failed people search must not pause
// TMDb for the title pages.
func TestFailedPeopleSearchLeavesTitlePagesAlone(t *testing.T) {
	provider := tmdbServing(t, func(path, _ string) (int, string) {
		if strings.HasPrefix(path, "/3/search/person") {
			return 500, `{}`
		}
		return 200, `{"id":1,"title":"Film"}`
	})
	service := NewService([]Provider{provider}, Options{})
	defer service.Close()
	if _, err := service.SearchPeople(context.Background(), "someone"); err == nil {
		t.Fatal("want an error from a failing people search")
	}
	if result := service.Detail(context.Background(), "tmdb:movie:1"); !result.Found {
		t.Fatalf("title page failed after a people search failed: %+v", result)
	}
}

func TestPersonRejectsBadIDWithoutAsking(t *testing.T) {
	provider := tmdbServing(t, func(path, _ string) (int, string) {
		t.Errorf("unexpected request %s", path)
		return 500, `{}`
	})
	service := NewService([]Provider{provider}, Options{})
	defer service.Close()
	for _, id := range []string{"", "0", "abc", "1/images", "../movie/1"} {
		if _, err := service.Person(context.Background(), id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("Person(%q) err = %v", id, err)
		}
	}
}
