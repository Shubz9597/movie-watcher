package catalog

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// 2026-12-07: "Trending series" showed four cards. The row filtered one mixed
// trending list (15 movies, 4 series, the rest anime); asking for series
// alone gets TMDb's full page of trending series.
func TestTrendingOfOneTypeIsAFullPageOfThatType(t *testing.T) {
	var asked []string
	server := newStubServer(t, func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path+"?page="+r.URL.Query().Get("page"))
		media := strings.Split(r.URL.Path, "/")[3]
		rows := make([]string, 0, 20)
		for i := range 20 {
			if media == "tv" {
				rows = append(rows, fmt.Sprintf(`{"id":%d,"name":"Show %d","first_air_date":"2026-01-01","original_language":"en","genre_ids":[18]}`, 1000+i, i))
			} else {
				rows = append(rows, fmt.Sprintf(`{"id":%d,"title":"Film %d","release_date":"2026-01-01","original_language":"en","genre_ids":[28]}`, 2000+i, i))
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"page":1,"total_pages":9,"results":[%s]}`, strings.Join(rows, ","))
	})
	anilist := NewAniList(AniListOptions{BaseURL: "http://127.0.0.1:1"}) // must not be asked for series or movies
	s := NewService([]Provider{NewTMDb(TMDbOptions{BaseURL: server.URL, APIKey: "k"}), anilist}, Options{})
	defer s.Close()

	series := s.SectionQuery(context.Background(), SectionQuery{Kind: "trending", Type: TypeSeries})
	if len(series.Titles) != 20 || len(series.DegradedProviders) != 0 {
		t.Fatalf("trending series = %d titles, degraded %v; want 20 and none", len(series.Titles), series.DegradedProviders)
	}
	for _, title := range series.Titles {
		if title.Type != TypeSeries {
			t.Fatalf("trending series has %s %q", title.Type, title.Title)
		}
	}
	movies := s.SectionQuery(context.Background(), SectionQuery{Kind: "popular", Type: TypeMovie, Page: 2})
	if len(movies.Titles) != 20 || movies.Titles[0].Type != TypeMovie || movies.TotalPages != 9 {
		t.Fatalf("popular movies page 2 = %d titles, total pages %d", len(movies.Titles), movies.TotalPages)
	}
	if want := "/3/trending/tv/day?page=1 /3/trending/movie/week?page=2"; strings.Join(asked, " ") != want {
		t.Fatalf("asked TMDb for %q, want %q", strings.Join(asked, " "), want)
	}
}
