package framework

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The static-slot fleet gate (plan 069 phase 1 item 5, #1212): with
// BOS_DEV_STATIC on, every local backend slot is a thin supervisor-spawned
// static server (built dist + health, no plugin runtime — zero serve-side
// initialize) and the workspace's builders run as supervisor siblings. The
// death-contract fixture's three local backend slots (api, fakea, fakeb) plus
// host and ui give exactly 8 supervised units: 3 thin serves + 3 rspack
// builders + the 2 fake frontend services. That per-slot shape (2 units per
// backend slot, no serve-internal children) is what plan 104 measured against
// the ≤26 bar — the fixture pins it; composition-scaled totals ride the boot
// metrics. The fixture workspaces have no rspack and no dist, so the slots'
// /remoteEntry.js readiness lapses (short deadline below) — the gate asserts
// the fleet shape and the truthful slot health, not build convergence.
func TestStaticSlotFleetGate(t *testing.T) {
	t.Parallel()
	acquireStackSlot(t)
	defer releaseStackSlot()

	stack := StartStackWithEnv(t, blockStaticFleet, filepath.Join(t.TempDir(), "pids.json"),
		[]string{"BOS_DEV_STATIC=*", "BOS_READINESS_DEADLINE_MS=15000"}, fixtureDir(t))

	// The per-slot fleet shape: one thin serve + one builder per backend slot.
	const fixtureBackendSlots = 3
	const expectedUnits = 2*fixtureBackendSlots + 2 // + host + ui
	if len(stack.ChildPids) != expectedUnits {
		t.Fatalf("static fleet should be exactly %d supervised units (thin serve + builder per backend slot, host, ui), got %d: %v",
			expectedUnits, len(stack.ChildPids), stack.ChildPids)
	}

	// Plan 069's phase-1 gate, kept visible: the whole tree stays under the bar.
	pids := stack.SnapshotPids()
	if len(pids) > 26 {
		t.Fatalf("static fleet gate: process tree exceeded the ≤26 bar: %d (%v)", len(pids), pids)
	}

	// The thin static servers are stable unit processes — one per backend slot.
	// Poll each slot's /health to readiness instead of a settle sleep: every
	// server must be up before the log assertions below can be trusted.
	staticPorts := []int{
		blockStaticFleet + 1, // api
		blockStaticFleet + 10,
		blockStaticFleet + 11,
	}
	for _, port := range staticPorts {
		awaitHealthOK(t, "http://127.0.0.1:"+strconv.Itoa(port)+"/health")
	}
	// Scoped to this stack's ports — sibling fixture tests boot their own
	// statics concurrently now that static delivery is the default.
	if n := countFleetStatics(t, staticPorts); n != fixtureBackendSlots {
		t.Fatalf("expected %d every-plugin-static.mjs processes (one per backend slot), got %d", fixtureBackendSlots, n)
	}

	// Zero serve-side initialize: no static slot may log the serve-side load
	// line — the host executes the backend in-process. All three servers are
	// confirmed up, so any (wrongly) spawned full dev serve would by now have
	// logged its startup line — its absence is the reshape-held assertion (the
	// fixture has no dist, so a full serve cannot reach "Plugin ready:", making
	// that line alone too weak here).
	log := stackLogFile(t, blockStaticFleet)
	if strings.Contains(log, "Plugin ready:") {
		t.Fatalf("serve-side initialize ran in a static slot — \"Plugin ready:\" found in the stack log:\n%s", tailString(log, 2000))
	}
	if strings.Contains(log, "dev server listening on port") {
		t.Fatalf("a full dev serve spawned where a static slot was expected:\n%s", tailString(log, 2000))
	}

	// The slot serves the truthful static shape on its allocated port.
	status := fetchJSON(t, "http://127.0.0.1:"+strconv.Itoa(blockStaticFleet+1)+"/")
	if status["status"] != "static" {
		t.Fatalf("expected the api slot health to report status \"static\", got %v", status)
	}

	// Teardown kills the whole tree — thin servers and builders alike.
	stack.Signal(syscall.SIGTERM)
	stack.WaitExit(0)
	AssertTeardownComplete(t, pids, portList(stack), deadRetryWindow)
	AssertPortsFree(t, portList(stack), deadRetryWindow)
	AssertRegistryClean(t, stack.registryPath, stack.cmd.Process.Pid)
	AssertNoRepoSurvivors(t, stack.repoRoot, blockStaticFleet, stack.registryPath)
}

// TestStaticSlotAuthoredOptOut covers the authored flag end to end (no env
// gate): static delivery is the default, and the death-contract-static
// fixture's `dev: { mode: "full" }` on fakea opts exactly that slot back to
// the full dev serve — api and fakeb ride the default static shape.
func TestStaticSlotAuthoredOptOut(t *testing.T) {
	t.Parallel()
	acquireStackSlot(t)
	defer releaseStackSlot()

	stack := StartStackWithEnv(t, blockStaticAuthored, filepath.Join(t.TempDir(), "pids.json"),
		[]string{"BOS_READINESS_DEADLINE_MS=15000"}, staticFixtureDir(t))

	// host + ui + (api + builder:api) + plugin:fakea (full) + (plugin:fakeb + builder:plugin:fakeb)
	const expectedUnits = 7
	if len(stack.ChildPids) != expectedUnits {
		t.Fatalf("authored opt-out fleet should be exactly %d supervised units, got %d: %v",
			expectedUnits, len(stack.ChildPids), stack.ChildPids)
	}

	// Exactly the two default slots serve statically; fakea's full dev serve
	// (the fake service) does not spawn a static server. Scoped to this
	// stack's ports — sibling fixture tests boot their own statics concurrently.
	if n := countFleetStatics(t, []int{blockStaticAuthored + 1, blockStaticAuthored + 11}); n != 2 {
		t.Fatalf("expected 2 every-plugin-static.mjs processes (api + fakeb), got %d", n)
	}

	// Both default slots answer health; the opted-out slot's fake service
	// answers anything on its own port.
	awaitHealthOK(t, "http://127.0.0.1:"+strconv.Itoa(blockStaticAuthored+1)+"/health")  // api
	awaitHealthOK(t, "http://127.0.0.1:"+strconv.Itoa(blockStaticAuthored+11)+"/health") // fakeb
	awaitStatusOK(t, "http://127.0.0.1:"+strconv.Itoa(blockStaticAuthored+10)+"/")       // fakea (fake service: any GET -> 200 "ok")

	log := stackLogFile(t, blockStaticAuthored)
	if strings.Contains(log, "dev server listening on port") {
		t.Fatalf("a full dev serve spawned in an all-default fixture:\n%s", tailString(log, 2000))
	}

	stack.Signal(syscall.SIGTERM)
	stack.WaitExit(0)
	AssertTeardownComplete(t, stack.SnapshotPids(), portList(stack), deadRetryWindow)
	AssertPortsFree(t, portList(stack), deadRetryWindow)
	AssertRegistryClean(t, stack.registryPath, stack.cmd.Process.Pid)
	AssertNoRepoSurvivors(t, stack.repoRoot, blockStaticAuthored, stack.registryPath)
}

// countFleetStatics counts every-plugin-static.mjs processes bound to the
// given stack's ports (`--port <p>` rides the server argv) — port scoping
// keeps concurrent fixture stacks out of the count now that static delivery
// is the default for every dev boot.
func countFleetStatics(t *testing.T, ports []int) int {
	t.Helper()
	lines, err := psCommandLines()
	if err != nil {
		t.Fatalf("listing processes: %v", err)
	}
	count := 0
	for _, line := range lines {
		if !strings.Contains(line, "every-plugin-static.mjs") {
			continue
		}
		for _, port := range ports {
			if strings.Contains(line, "--port "+strconv.Itoa(port)) {
				count++
				break
			}
		}
	}
	return count
}

func stackLogFile(t *testing.T, basePort int) string {
	t.Helper()
	repoRoot := findRepoRoot(t)
	data, err := os.ReadFile(filepath.Join(repoRoot, ".bos", "logs", "framework-"+strconv.Itoa(basePort)+".log"))
	if err != nil {
		t.Fatalf("reading stack log: %v", err)
	}
	return string(data)
}

// awaitHealthOK polls a thin static server's /health until it answers 200 OK
// (the server's own liveness — independent of whether a dist has landed yet).
func awaitHealthOK(t *testing.T, url string) {
	t.Helper()
	client := &http.Client{Timeout: 5 * time.Second}
	deadline := time.Now().Add(deadRetryWindow)
	for {
		res, err := client.Get(url)
		if err == nil {
			body, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode == http.StatusOK && strings.TrimSpace(string(body)) == "OK" {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s never reported health OK: last err %v", url, err)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

// awaitStatusOK polls until a URL answers 200 (body-agnostic — the fake
// services answer any GET with 200 "ok").
func awaitStatusOK(t *testing.T, url string) {
	t.Helper()
	client := &http.Client{Timeout: 5 * time.Second}
	deadline := time.Now().Add(deadRetryWindow)
	for {
		res, err := client.Get(url)
		if err == nil {
			res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s never answered 200: last err %v", url, err)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func fetchJSON(t *testing.T, url string) map[string]any {
	t.Helper()
	client := &http.Client{Timeout: 5 * time.Second}
	var lastErr error
	deadline := time.Now().Add(deadRetryWindow)
	for {
		res, err := client.Get(url)
		if err == nil {
			var body map[string]any
			decodeErr := json.NewDecoder(res.Body).Decode(&body)
			res.Body.Close()
			if decodeErr == nil {
				return body
			}
			lastErr = decodeErr
		} else {
			lastErr = err
		}
		if time.Now().After(deadline) {
			t.Fatalf("GET %s never returned JSON: %v", url, lastErr)
		}
		time.Sleep(500 * time.Millisecond)
	}
}
