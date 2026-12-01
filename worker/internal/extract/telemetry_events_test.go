package extract

import "testing"

func TestDetectTelemetryEventsGroupsCandidates(t *testing.T) {
	packets := eventTestPackets(
		[4]float32{30, 0, 0, 0},
		[4]float32{28, 0.4, 1, 0},
		[4]float32{25, 0.8, 1, 0},
		[4]float32{24, 2.0, 0, 0},
		[4]float32{24, 2.0, 0, 0},
		[4]float32{24, 0, 0, 0},
	)

	events := DetectTelemetryEvents(packets, 60)
	if len(events) != 1 {
		t.Fatalf("event count = %d, want 1", len(events))
	}
	if !hasEventKind(events[0], EventHardBraking) || !hasEventKind(events[0], EventRapidRotation) {
		t.Fatalf("grouped event kinds = %v, want hard braking and rapid rotation", events[0].Kinds)
	}
	if events[0].LapNumber != 0 || events[0].SessionTimeSeconds != 1.0/60.0 {
		t.Fatalf("unexpected grouped event timing: %+v", events[0])
	}
	if events[0].Confidence != 1 {
		t.Fatalf("confidence = %v, want 1", events[0].Confidence)
	}
}

func TestDetectTelemetryEventsPreservesSeparateCandidates(t *testing.T) {
	packets := eventTestPackets(
		[4]float32{25, 0, 0, 0},
		[4]float32{24, 1.6, 0, 0},
		[4]float32{20, 1.8, 0, 0},
		[4]float32{18, 1.7, 0, 0},
		[4]float32{17, 1.6, 0, 0},
		[4]float32{16, 0, 0, 0},
	)
	config := DefaultTelemetryEventDetectorConfig()
	config.GroupingIntervalSeconds = 0.5

	events := DetectTelemetryEventsWithConfig(packets, 1, config)
	if len(events) != 5 {
		t.Fatalf("event count = %d, want 5", len(events))
	}
	for index, event := range events {
		if !hasEventKind(event, EventRapidRotation) {
			t.Errorf("event %d kinds = %v, want rapid rotation", index, event.Kinds)
		}
	}
}

func TestDetectTelemetryEventsLapTimingUsesObservedTransition(t *testing.T) {
	partialLap := eventTestPackets(
		[4]float32{25, 0, 0, 0},
		[4]float32{24, 1.6, 0, 0},
	)
	partialLap[0].CurrentLapNumber = 2
	partialLap[1].CurrentLapNumber = 2
	events := DetectTelemetryEvents(partialLap, 60)
	if len(events) != 1 || events[0].HasLapTime || events[0].LapNumber != 2 {
		t.Fatalf("initial partial-lap event should be untimed: %+v", events)
	}

	transition := eventTestPackets(
		[4]float32{25, 0, 0, 0},
		[4]float32{24, 0, 0, 0},
		[4]float32{23, 1.6, 0, 0},
	)
	transition[0].CurrentLapNumber = 2
	transition[1].CurrentLapNumber = 3
	transition[2].CurrentLapNumber = 3
	events = DetectTelemetryEvents(transition, 60)
	if len(events) != 1 || !events[0].HasLapTime || events[0].LapNumber != 3 {
		t.Fatalf("post-transition event should have lap timing: %+v", events)
	}
	if events[0].LapTimeSeconds < 0.0166 || events[0].LapTimeSeconds > 0.0167 {
		t.Fatalf("lap time = %f, want about 1/60 second", events[0].LapTimeSeconds)
	}
}

func eventTestPackets(samples ...[4]float32) []GT7Packet {
	packets := make([]GT7Packet, 0, len(samples))
	for index, sample := range samples {
		frame := makeGT7Frame(int32(index), 0, 0, sample[0], sample[1])
		frame[0x92] = uint8(sample[2] * 255)
		packet, err := ParseGT7Packet(frame)
		if err != nil {
			panic(err)
		}
		packets = append(packets, packet)
	}
	return packets
}

func hasEventKind(event TelemetryEvent, kind TelemetryEventKind) bool {
	_, exists := event.Kinds[kind]
	return exists
}
