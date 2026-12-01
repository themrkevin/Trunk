package extract

import (
	"os"
	"path/filepath"
	"testing"
)

func TestGoldenSessionFixture(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "testdata", "GT7_Manual_2026-08-22T12-27-49.race")
	if _, err := os.Stat(fixturePath); err != nil {
		t.Skip("golden .race fixture is absent; run scripts/fetch-fixtures.sh to enable this test")
	}

	file, err := os.Open(fixturePath)
	if err != nil {
		t.Fatalf("open golden fixture: %v", err)
	}
	defer file.Close()

	inspection, err := InspectSession(file)
	if err != nil {
		t.Fatalf("InspectSession() error = %v", err)
	}
	if inspection.PacketCount != 7_788 {
		t.Errorf("packet count = %d (invalid=%d), want 7788", inspection.PacketCount, inspection.InvalidPacketCount)
	}
	if difference := inspection.DurationSeconds - 129.80; difference < -0.02 || difference > 0.02 {
		t.Errorf("duration = %f seconds, want about 129.80", inspection.DurationSeconds)
	}
	if len(inspection.Phases) == 0 {
		t.Error("expected at least one observed session phase")
	}
	if inspection.PeakAccelerationEvent == nil || inspection.PeakLateralCentripetalEvent == nil {
		t.Error("expected peak acceleration and lateral events")
	}

	packetFile, err := os.Open(fixturePath)
	if err != nil {
		t.Fatalf("reopen golden fixture for packet loading: %v", err)
	}
	defer packetFile.Close()
	loaded, err := LoadSessionPackets(packetFile)
	if err != nil {
		t.Fatalf("LoadSessionPackets() error = %v", err)
	}
	events := DetectTelemetryEvents(loaded.Packets, loaded.Header.SampleRate)
	windows := AnalyzeCornerPerformance(loaded.Packets, events, loaded.Header.SampleRate)
	evidence := ExtractCornerEvidence(loaded.Packets, windows, loaded.Header.SampleRate)
	if len(evidence) == 0 {
		t.Fatal("expected non-empty corner evidence from the golden fixture")
	}
}
