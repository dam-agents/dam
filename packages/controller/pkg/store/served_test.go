package store

import (
	"testing"
	"time"
)

// TEST_SCENARIO: A leader's liveness probe reads when the store last answered, with a five-second budget, while a relist holds the fleet mutex for a whole comparison of the fleet. That read must answer anyway, and a store that has not answered yet must say so as the zero time, which the probe reads as "the first list is still owed" rather than as an outage.
func TestServedAtAnswersWhileTheFleetIsHeld(t *testing.T) {
	if !(&Store{}).ServedAt().IsZero() {
		t.Fatal("a store that has not answered yet publishes a time")
	}
	s := &Store{}
	s.servedAt.Store(1234)
	s.mu.Lock()
	defer s.mu.Unlock()
	answered := make(chan time.Time, 1)
	go func() { answered <- s.ServedAt() }()
	select {
	case at := <-answered:
		if at.Unix() != 1234 {
			t.Fatalf("the published answer moved: %d", at.Unix())
		}
	case <-time.After(time.Second):
		t.Fatal("ServedAt waited on the fleet mutex, which a relist holds while it compares the whole fleet")
	}
}
