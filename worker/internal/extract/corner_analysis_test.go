package extract

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestPotentialAnomalyJSONMatchesExtractionContract(t *testing.T) {
	for _, warnings := range [][]string{nil, {"anchorLapTimeUnavailable"}} {
		candidates := potentialAnomaliesFromDomainTags(
			CornerEvidenceDomainTags{RideControl: "caution"}, 0.8, warnings,
		)
		encoded, err := json.Marshal(candidates)
		if err != nil {
			t.Fatal(err)
		}
		var decoded []map[string]any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			t.Fatal(err)
		}
		if len(decoded) != 1 {
			t.Fatalf("got %d candidates, want 1", len(decoded))
		}
		candidate := decoded[0]
		if _, exists := candidate["class"]; exists {
			t.Fatal("unexpected legacy class field")
		}
		if candidate["anomalyClass"] != "rideControl" || candidate["confirmationStatus"] != "candidate" {
			t.Fatalf("unexpected candidate: %v", candidate)
		}
		reasonCodes, ok := candidate["reasonCodes"].([]any)
		if !ok || len(reasonCodes) != len(warnings) {
			t.Fatalf("reasonCodes = %v, want array with %d entries", candidate["reasonCodes"], len(warnings))
		}
		if len(warnings) > 0 && !reflect.DeepEqual(reasonCodes, []any{warnings[0]}) {
			t.Fatalf("reasonCodes = %v, want %v", reasonCodes, warnings)
		}
	}
}

func TestCornerAnalysisAndEvidenceMatchTelemetryKitFixture(t *testing.T) {
	packets := cornerTestPackets(t)
	events := DetectTelemetryEvents(packets, 10)
	windows := AnalyzeCornerPerformance(packets, events, 10)
	if len(windows) != 1 {
		t.Fatalf("window count = %d, want 1; events=%+v", len(windows), events)
	}
	window := windows[0]
	if !window.IsPossibleCorner || window.EntryGear != 2 || window.MinimumSpeedGear != 1 || window.ExitGear != 1 {
		t.Fatalf("unexpected corner window gears/validity: %+v", window)
	}
	if window.EntrySpeedMetersPerSecond != 30 || window.MinimumSpeedMetersPerSecond != 10 || window.ExitSpeedMetersPerSecond != 12 {
		t.Fatalf("unexpected corner window speeds: %+v", window)
	}
	if window.ThrottlePickupTimeSeconds == nil || *window.ThrottlePickupTimeSeconds < 0.299 || *window.ThrottlePickupTimeSeconds > 0.301 {
		t.Fatalf("throttle pickup time = %v, want 0.3", window.ThrottlePickupTimeSeconds)
	}
	if window.SpeedRecoveryMetersPerSecond != 2 {
		t.Fatalf("speed recovery = %v, want 2", window.SpeedRecoveryMetersPerSecond)
	}

	evidence := ExtractCornerEvidence(packets, windows, 10)
	if len(evidence) != 1 {
		t.Fatalf("evidence count = %d, want 1", len(evidence))
	}
	item := evidence[0]
	if item.CornerIndex != 0 || item.LapNumber != 0 || item.AnchorLapTimeSeconds != nil {
		t.Fatalf("unexpected evidence identity/lap timing: %+v", item)
	}
	if item.ThrottlePickupDelaySeconds == nil || *item.ThrottlePickupDelaySeconds < 0.099 || *item.ThrottlePickupDelaySeconds > 0.101 {
		t.Fatalf("throttle pickup delay = %v, want 0.1", item.ThrottlePickupDelaySeconds)
	}
	if item.ExitAccelerationEstimateMetersPerSecondSquared < 19.99 || item.ExitAccelerationEstimateMetersPerSecondSquared > 20.01 {
		t.Fatalf("exit acceleration = %v, want 20", item.ExitAccelerationEstimateMetersPerSecondSquared)
	}
	if item.DomainTags.GripUtilization != "ready" || item.DomainTags.RideControl != "caution" || item.DomainTags.AeroInfluence != "unavailable" {
		t.Fatalf("unexpected domain tags: %+v", item.DomainTags)
	}
	if len(item.PotentialAnomalies) != 3 {
		t.Fatalf("potential anomaly count = %d, want 3: %+v", len(item.PotentialAnomalies), item.PotentialAnomalies)
	}
	for _, potential := range item.PotentialAnomalies {
		if potential.ConfirmationStatus != "candidate" {
			t.Fatalf("unexpected confirmation status: %+v", potential)
		}
	}
	if !containsWarning(item.DataWarnings, "anchorLapTimeUnavailable") || !containsWarning(item.DataWarnings, "domainSignalsUnavailable:aeroHighSpeedContext") {
		t.Fatalf("unexpected evidence warnings: %v", item.DataWarnings)
	}
}

func TestCornerEvidenceKeepsAbsentThrottlePickupTimesNull(t *testing.T) {
	packets := cornerTestPackets(t)
	events := DetectTelemetryEvents(packets, 10)
	windows := AnalyzeCornerPerformance(packets, events, 10)
	if len(windows) != 1 {
		t.Fatalf("window count = %d, want 1", len(windows))
	}
	window := windows[0]
	window.AnchorEvent.HasLapTime = true
	window.AnchorEvent.LapTimeSeconds = 12.5
	window.ThrottlePickupTimeSeconds = nil

	evidence := ExtractCornerEvidence(packets, []CornerPerformanceWindow{window}, 10)
	if len(evidence) != 1 {
		t.Fatalf("evidence count = %d, want 1", len(evidence))
	}
	if evidence[0].ThrottlePickupLapTimeSeconds != nil || evidence[0].ThrottlePickupSessionTimeSeconds != nil || evidence[0].ThrottlePickupDelaySeconds != nil {
		t.Fatalf("absent throttle pickup fields should all be null: %+v", evidence[0])
	}
}

func cornerTestPackets(t *testing.T) []GT7Packet {
	t.Helper()
	samples := []struct {
		speed    float32
		yawRate  float32
		brake    float32
		throttle float32
		steering float32
		gear     uint8
	}{
		{speed: 30, throttle: 0, steering: 0.2, gear: 2},
		{speed: 29, yawRate: 0.2, brake: 1, steering: 0.3, gear: 1},
		{speed: 10, yawRate: 0.4, brake: 1, steering: 0.4, gear: 1},
		{speed: 12, yawRate: 0.3, throttle: 0.5, steering: 0.2, gear: 1},
		{speed: 16, yawRate: 0.1, throttle: 0.8, steering: 0.1, gear: 2},
	}
	packets := make([]GT7Packet, 0, len(samples))
	for index, sample := range samples {
		frame := makeGT7Frame(int32(index), 0, 0, sample.speed, sample.yawRate)
		frame[0x90] = sample.gear
		frame[0x91] = uint8(sample.throttle * 255)
		frame[0x92] = uint8(sample.brake * 255)
		putFloat32(frame, 0x12C, sample.steering)
		packet, err := ParseGT7Packet(frame)
		if err != nil {
			t.Fatalf("ParseGT7Packet() error = %v", err)
		}
		packets = append(packets, packet)
	}
	return packets
}

func containsWarning(warnings []string, expected string) bool {
	for _, warning := range warnings {
		if warning == expected {
			return true
		}
	}
	return false
}
