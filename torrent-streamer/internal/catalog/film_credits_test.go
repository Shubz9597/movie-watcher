package catalog

import (
	"context"
	"errors"
	"testing"

	"torrent-streamer/internal/animemap"
)

func filmService(t *testing.T, tmdb Provider) *Service {
	t.Helper()
	list, err := animemap.Parse([]byte(`[
	 {"type":"MOVIE","anilist_id":21519,"imdb_id":["tt5311514"],"themoviedb_id":{"movie":[372058]}},
	 {"type":"MOVIE","anilist_id":43,"imdb_id":["tt0113568"],"themoviedb_id":{"tv":1095}},
	 {"type":"TV","anilist_id":5,"imdb_id":["tt5"],"themoviedb_id":{"movie":[1]}}]`))
	if err != nil {
		t.Fatal(err)
	}
	anilist := &fakeProvider{name: "anilist", detailFn: func(_ context.Context, request DetailRequest) (Title, error) {
		id := request.ProviderIDs["anilist"]
		if id == "" {
			return Title{}, ErrNotFound
		}
		return Title{ID: "anilist:" + id, Type: TypeAnime, Title: "AniList name", Year: 2016, ProviderIDs: map[string]string{"anilist": id}}, nil
	}}
	service := NewService([]Provider{tmdb, anilist}, Options{AnimeMap: func() *animemap.Map { return list }})
	t.Cleanup(service.Close)
	return service
}

func TestAnimeFilmTakesItsCastFromTMDb(t *testing.T) {
	service := filmService(t, tmdbServing(t, func(path, _ string) (int, string) {
		switch path {
		case "/3/find/tt0113568":
			return 200, `{"movie_results":[{"id":9323}]}`
		case "/3/movie/372058", "/3/movie/9323":
			return 200, `{"id":1,"title":"TMDb name","release_date":"1999-01-01","credits":{"cast":[{"id":1,"name":"Voice","character":"Lead"}],"crew":[{"id":2,"name":"Makoto Shinkai","job":"Director"}]},
			 "videos":{"results":[{"site":"YouTube","type":"Trailer","key":"yt"}]}}`
		}
		t.Errorf("unexpected request %s", path)
		return 404, `{}`
	}))
	for _, id := range []string{"anilist:21519", "anilist:43"} {
		got := service.Detail(context.Background(), id).Title
		if len(got.Cast) != 1 || names(got.Directors) != "Makoto Shinkai" || got.Trailer != "yt" {
			t.Fatalf("%s has no credits: %+v", id, got)
		}
		if got.ID != id || got.Title != "AniList name" || got.Year != 2016 || got.ProviderIDs["tmdb"] != "" {
			t.Fatalf("%s must stay its own title: %+v", id, got)
		}
	}
	if got := service.Detail(context.Background(), "anilist:5"); len(got.Title.Cast) != 0 {
		t.Fatalf("a series entry is not a film: %+v", got.Title.Cast)
	}
}

func TestAnimeFilmOpensWithoutTMDb(t *testing.T) {
	tmdb := &fakeProvider{name: "tmdb", detailFn: func(context.Context, DetailRequest) (Title, error) {
		return Title{}, errors.New("reset")
	}}
	result := filmService(t, tmdb).Detail(context.Background(), "anilist:21519")
	if !result.Found || result.Title.Title != "AniList name" || !result.unconfirmed {
		t.Fatalf("film page = %+v, want it shown and retried soon", result)
	}
}
