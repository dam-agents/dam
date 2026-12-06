package vmrunner

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// TEST_SCENARIO: the controller mints the usage capability in Go and the runner checks it in Rust; minting from the fixture's token must give exactly its capability, and the capability must not carry the token.
func TestAUsageCapabilityIsWhatTheContractSays(t *testing.T) {
	fixture := decodeStrictly[struct {
		Token      string `json:"token"`
		Capability string `json:"capability"`
	}](t, "usage-capability.json", contractFixture(t, "usage-capability.json"))

	got := MintUsageCapability(fixture.Token)
	assert.Equal(t, fixture.Capability, got)
	assert.NotContains(t, got, fixture.Token)
}
