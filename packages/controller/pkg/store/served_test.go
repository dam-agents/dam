package store

import (
	"slices"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/tools/cache"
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

// TEST_SCENARIO: The client-go indexer is the store's sole in-process fleet cache: Names returns sorted agent names from it, the namespace lister serves the same objects, and a feed deletion removes an agent by ExplicitKey without manufacturing an Unstructured object.
func TestIndexerCacheNamesListerAndForget(t *testing.T) {
	s := &Store{
		namespace: "test-ns",
		indexer:   cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}),
	}
	for _, name := range []string{"zeta", "alpha"} {
		u := &unstructured.Unstructured{Object: map[string]any{
			"metadata": map[string]any{"name": name, "namespace": "test-ns"},
		}}
		if err := s.indexer.Update(u); err != nil {
			t.Fatalf("updating indexer: %v", err)
		}
	}
	if got := s.Names(); !slices.Equal(got, []string{"alpha", "zeta"}) {
		t.Fatalf("Names() = %v, want [alpha zeta]", got)
	}
	if _, err := s.Lister().ByNamespace("test-ns").Get("alpha"); err != nil {
		t.Fatalf("lister Get(alpha): %v", err)
	}
	items, err := s.Lister().ByNamespace("test-ns").List(labels.Everything())
	if err != nil || len(items) != 2 {
		t.Fatalf("lister List: len=%d err=%v", len(items), err)
	}
	s.forget("alpha")
	s.forget("missing")
	if got := s.Names(); !slices.Equal(got, []string{"zeta"}) {
		t.Fatalf("Names() after forget = %v, want [zeta]", got)
	}
	if _, err := s.Lister().ByNamespace("test-ns").Get("alpha"); !apierrors.IsNotFound(err) {
		t.Fatalf("lister Get(alpha) after forget = %v, want NotFound", err)
	}
}
