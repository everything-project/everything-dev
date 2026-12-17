package regression

import (
	"encoding/json"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"everything.dev/regression/http/internal/regtest"
)

var baseURL string

// The published-chain contract's preconditions, checked before the 8-minute
// boot (issue #1668): the window gate reports inter-release skew (exit 2 →
// the leg is a no-op this window and the nightly stays a drift alarm, not a
// guaranteed red) and pin staleness (exit 3 → the fixture would test a dead
// composition — the leg fails loud instead of producing oblique SSR-shape
// reds). Any other outcome (aligned, or the gate state is undeterminable)
// runs the leg — a registry outage must not mask a real regression.
func backcompatGate() (skewed bool, stale bool) {
	script := filepath.Join("..", "lib", "backcompat-window.mjs")
	cmd := exec.Command("node", script)
	out, err := cmd.CombinedOutput()
	log.Printf("backcompat gate: %s", strings.TrimSpace(string(out)))
	return err != nil && strings.Contains(string(out), "skewed"),
		err != nil && strings.Contains(string(out), "stale")
}

func TestMain(m *testing.M) {
	if regtest.Mode() == regtest.ModeBackcompat {
		skewed, stale := backcompatGate()
		if stale {
			log.Println("backcompat fixture stale — bump tests/regression/backcompat-pin.json to the released framework version")
			os.Exit(1)
		}
		if skewed {
			log.Println("backcompat skipped: inter-release window open — see the gate output above")
			os.Exit(0)
		}
	}

	regtest.ResetPluginDatabases()

	log.Println("Starting regression test server...")
	proc := regtest.Start(nil)
	if proc == nil {
		log.Println("ERROR: Start returned nil (server failed to start)")
		os.Exit(1)
	}
	baseURL = proc.BaseURL
	log.Printf("Base URL: %s", baseURL)
	regtest.WaitForReady(nil, proc)

	log.Println("Server ready, running tests...")
	code := m.Run()
	log.Println("Tests complete, stopping server...")
	proc.Stop()
	os.Exit(code)
}

func must[T any](t *testing.T, val T, err error) T {
	t.Helper()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	return val
}

func decode[T any](t *testing.T, body string) T {
	t.Helper()
	var v T
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		t.Fatalf("decoding JSON: %v\nBody: %s", err, body)
	}
	return v
}
