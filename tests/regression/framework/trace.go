package framework

import (
	"encoding/json"
	"os"
	"sync"
)

// TraceRecorder emits the JSON Lines observations `everystate conform`
// checks a real run against (formal/specs, the #1372 conform link). The
// recorder is inert unless BOS_CONFORM_TRACE names an output file — the
// committed traces under formal/traces are recorded by running the suite
// with it set. Actions are the spec's action names; the conform matcher
// walks the model itself, so the recorder only needs the coarse events
// the test actually observes.
type TraceRecorder struct {
	path string
	mu   sync.Mutex
	file *os.File
}

// NewTraceRecorder opens the trace file and writes the initial-state
// observation (an empty state object — the spec's Init predicate supplies
// the initial values). Returns nil when BOS_CONFORM_TRACE is unset.
func NewTraceRecorder(path string) *TraceRecorder {
	if path == "" {
		return nil
	}
	file, err := os.Create(path)
	if err != nil {
		return nil
	}
	_, _ = file.WriteString("{}\n")
	return &TraceRecorder{path: path, file: file}
}

// Record appends one action observation.
func (t *TraceRecorder) Record(action string, params ...string) {
	t.RecordState(action, params, nil)
}

// RecordState appends one action observation with the observed state
// snapshot — pinning the spec variables the test actually observed, so the
// conform checker cannot fill the unlogged gaps with steps the real run
// never took.
func (t *TraceRecorder) RecordState(action string, params []string, state map[string]any) {
	if t == nil || t.file == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	entry := struct {
		Action string         `json:"action,omitempty"`
		Params []string       `json:"params,omitempty"`
		State  map[string]any `json:"state,omitempty"`
	}{Action: action, Params: params, State: state}
	line, err := json.Marshal(entry)
	if err != nil {
		return
	}
	_, _ = t.file.Write(append(line, '\n'))
}

// Close flushes the trace file.
func (t *TraceRecorder) Close() {
	if t == nil || t.file == nil {
		return
	}
	_ = t.file.Close()
}
