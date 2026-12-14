package agentstore

import "testing"

func TestRefusal(t *testing.T) {
	absorbedMarker := map[string]string{MarkerKey: ModePostgres, KeyAbsorbed: "2026-10-24T00:00:00Z"}

	cases := []struct {
		name   string
		mode   string
		marker map[string]string
		refuse bool
	}{
		{"the custom resources stay authoritative", ModeCRD, nil, false},
		{"a marked store strands a build on the custom resources", ModeCRD, map[string]string{MarkerKey: ModePostgres}, true},
		{"a marked and absorbed store strands it too", ModeCRD, absorbedMarker, true},
		{"a store configured as Postgres with nothing absorbed", ModePostgres, nil, true},
		{"a switch that left no absorb stamp", ModePostgres, map[string]string{MarkerKey: ModePostgres}, true},
		{"an absorbed store", ModePostgres, absorbedMarker, false},
		{"a marked store this build cannot read", ModeCRD, map[string]string{MarkerKey: "frozen"}, true},
		{"an unknown mode", "sqlite", nil, true},
		{"the contract release before the absorb", ModeContract, nil, true},
		{"the contract release on an absorbed store", ModeContract, absorbedMarker, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Refusal(tc.mode, tc.marker)
			if tc.refuse && got == "" {
				t.Fatalf("Refusal(%q, %v) = \"\", want a refusal", tc.mode, tc.marker)
			}
			if !tc.refuse && got != "" {
				t.Fatalf("Refusal(%q, %v) = %q, want no refusal", tc.mode, tc.marker, got)
			}
		})
	}
}

func TestReadsRows(t *testing.T) {
	for _, mode := range []string{ModePostgres, ModeContract} {
		if !ReadsRows(mode) {
			t.Fatalf("ReadsRows(%q) = false, want true: that release has no custom-resource reader", mode)
		}
	}
	if ReadsRows(ModeCRD) {
		t.Fatal("ReadsRows(crd) = true, want false: that release reads the custom resources")
	}
}
