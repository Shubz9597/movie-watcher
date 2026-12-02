package catalog

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"testing/synctest"
	"time"
)

// 2026-12-02: a recommendations refresh queued many calls; the time they
// spent waiting for a connection slot counted against each provider, so TMDb
// and Cinemeta "timed out", were paused for everyone, and opening a title
// showed "all catalog providers failed".
func TestWaitingForASlotDoesNotPauseTheProvider(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := NewService(nil, Options{RequestTimeout: time.Second, ProviderTimeout: 8 * time.Second})
		defer s.Close()
		// Eight slow calls hold every slot for 0.9s; TMDb then needs 0.3s.
		// Its 1s must start when it is asked, not when it joined the queue.
		for i := range 8 {
			go s.fetchCached(t.Context(), "slow", strconv.Itoa(i), func(context.Context) (any, error) {
				time.Sleep(900 * time.Millisecond)
				return "slow", nil
			})
		}
		synctest.Wait()
		got := s.fetchCached(t.Context(), "tmdb", "a", func(ctx context.Context) (any, error) {
			select {
			case <-time.After(300 * time.Millisecond):
				return "a", nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		})
		if got.err != nil || got.value != "a" {
			t.Fatalf("tmdb after waiting for a slot = %+v, want its answer", got)
		}
		if err := s.failed("tmdb", "b"); err != nil {
			t.Fatalf("tmdb paused for everyone: %v", err)
		}
	})
}

func TestEverySlotTakenIsBusyNotAnOutage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := NewService(nil, Options{RequestTimeout: time.Second, ProviderTimeout: 8 * time.Second})
		defer s.Close()
		release := make(chan struct{})
		for i := range 8 {
			go s.fetchCached(t.Context(), "slow", strconv.Itoa(i), func(context.Context) (any, error) {
				<-release
				return "slow", nil
			})
		}
		synctest.Wait()
		busy := s.fetchCached(t.Context(), "tmdb", "a", func(context.Context) (any, error) { return "a", nil })
		if !errors.Is(busy.err, errProvidersBusy) {
			t.Fatalf("call with every slot taken = %v, want errProvidersBusy", busy.err)
		}
		close(release)
		synctest.Wait()
		if got := s.fetchCached(t.Context(), "tmdb", "b", func(context.Context) (any, error) { return "b", nil }); got.err != nil || got.value != "b" {
			t.Fatalf("tmdb once slots are free = %+v, want its answer", got)
		}
	})
}

func TestBackgroundWorkKeepsForegroundSlotsFree(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := NewService(nil, Options{RequestTimeout: time.Second, ProviderTimeout: 8 * time.Second})
		defer s.Close()
		release := make(chan struct{})
		background := WithBackground(t.Context())
		for i := range 4 {
			go s.fetchCached(background, "tmdb", "rec"+strconv.Itoa(i), func(context.Context) (any, error) {
				<-release
				return "rec", nil
			})
		}
		synctest.Wait()
		start := time.Now()
		got := s.fetchCached(t.Context(), "tmdb", "opened", func(context.Context) (any, error) { return "title", nil })
		if got.err != nil || got.value != "title" || time.Since(start) != 0 {
			t.Fatalf("opened title behind background work = %+v after %v, want an immediate answer", got, time.Since(start))
		}
		// A fifth background call waits for the background slots only.
		if extra := s.fetchCached(background, "tmdb", "rec-extra", func(context.Context) (any, error) { return "x", nil }); !errors.Is(extra.err, errProvidersBusy) {
			t.Fatalf("fifth background call = %+v, want it to wait for background slots", extra)
		}
		close(release)
		synctest.Wait()
	})
}

func TestProviderThatKeepsTimingOutIsPausedLonger(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := NewService(nil, Options{RequestTimeout: time.Second, ProviderTimeout: 8 * time.Second})
		defer s.Close()
		hang := func(ctx context.Context) (any, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		}
		pausedFor := func() time.Duration {
			start := time.Now()
			for s.failed("jikan", "probe") != nil {
				time.Sleep(time.Second)
			}
			return time.Since(start)
		}
		for i, want := range []time.Duration{5 * time.Second, 10 * time.Second, 20 * time.Second} {
			reply := s.fetchCached(t.Context(), "jikan", "k"+strconv.Itoa(i), hang)
			if !errors.Is(reply.err, context.DeadlineExceeded) {
				t.Fatalf("timeout %d = %v, want deadline exceeded", i+1, reply.err)
			}
			if got := pausedFor(); got != want {
				t.Fatalf("pause after timeout %d = %v, want %v", i+1, got, want)
			}
		}
		// An answer resets it: the next timeout is a short pause again.
		if got := s.fetchCached(t.Context(), "jikan", "ok", func(context.Context) (any, error) { return "ok", nil }); got.err != nil {
			t.Fatalf("answer = %v", got.err)
		}
		s.fetchCached(t.Context(), "jikan", "again", hang)
		if got := pausedFor(); got != 5*time.Second {
			t.Fatalf("pause after an answer then a timeout = %v, want 5s", got)
		}
		// The pause never grows past two minutes.
		for i := range 10 {
			s.fetchCached(t.Context(), "jikan", "long"+strconv.Itoa(i), hang)
			pausedFor()
		}
		s.fetchCached(t.Context(), "jikan", "last", hang)
		if got := pausedFor(); got != maxTimeoutPause {
			t.Fatalf("longest pause = %v, want %v", got, maxTimeoutPause)
		}
	})
}
