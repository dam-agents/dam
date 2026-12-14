package vmrunner

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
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

// TEST_SCENARIO: the controller derives the ticket key in Go, the api-server signs tickets with it in TypeScript and the runner checks them in Rust; deriving from the fixture's token must give exactly its key, which is neither the token nor the usage capability's secret part.
func TestATicketKeyIsWhatTheContractSays(t *testing.T) {
	var fixture struct {
		Token     string `json:"token"`
		TicketKey string `json:"ticketKey"`
	}
	require.NoError(t, json.Unmarshal(contractFixture(t, "link-ticket.json"), &fixture))
	require.NotEmpty(t, fixture.TicketKey)

	got := MintTicketKey(fixture.Token)
	assert.Equal(t, fixture.TicketKey, got)
	assert.NotEqual(t, fixture.Token, got)
	assert.NotContains(t, MintUsageCapability(fixture.Token), got)
}
