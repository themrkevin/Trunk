package extract

import (
	"bytes"
	"errors"
	"math"
	"testing"
)

func TestInspectSessionStreamsStatsAndSkipsInvalidPackets(t *testing.T) {
	data := append(validRaceFileHeaderBytes(), makeGT7Frame(1, 1, 0, 10, 0.1)...)
	invalidFrame := makeGT7Frame(99, 99, 500, 100, 0)
	putUint32(invalidFrame, 0, 0xDEADBEEF)
	data = append(data, invalidFrame...)
	data = append(data, makeGT7Frame(2, 1, 1, 10, 0.1)...)
	data = append(data, makeGT7Frame(4, 2, 5, 20, 0.2)...)

	inspection, err := InspectSession(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("InspectSession() error = %v", err)
	}
	if inspection.PacketCount != 3 || inspection.InvalidPacketCount != 1 || inspection.SequenceGapCount != 1 {
		t.Fatalf("unexpected packet counts: %+v", inspection)
	}
	if math.Abs(inspection.DurationSeconds-0.05) > 0.000001 || inspection.LapFirst != 1 || inspection.LapLast != 2 {
		t.Fatalf("unexpected session timing or lap range: %+v", inspection)
	}
	if !inspection.HasCarCode || inspection.CarCode != 123_456 || len(inspection.Phases) != 1 || inspection.Phases[0] != PhaseDriving {
		t.Fatalf("unexpected session metadata: %+v", inspection)
	}
	if inspection.DerivedAccelerationSampleCount != 1 || inspection.PeakAccelerationEvent == nil {
		t.Fatalf("expected one consecutive-packet acceleration sample: %+v", inspection)
	}
	if math.Abs(float64(inspection.PeakAccelerationEvent.ValueG-60.0/9.80665)) > 0.0001 {
		t.Fatalf("peak acceleration G = %v", inspection.PeakAccelerationEvent.ValueG)
	}
	if inspection.TireSurfaceTemperature.Minimum != 20 || inspection.TireSurfaceTemperature.Maximum != 23 {
		t.Fatalf("unexpected tire temperature range: %+v", inspection.TireSurfaceTemperature)
	}
	if inspection.SurfaceTypes == nil || len(inspection.SurfaceTypes) != 2 || inspection.SurfaceTypes[0] != 'C' || inspection.SurfaceTypes[1] != 'T' {
		t.Fatalf("unexpected surface types: %q", inspection.SurfaceTypes)
	}
}

func TestInspectSessionRejectsTruncatedFrame(t *testing.T) {
	data := append(validRaceFileHeaderBytes(), make([]byte, 17)...)
	_, err := InspectSession(bytes.NewReader(data))
	if !errors.Is(err, ErrTruncatedRaceFrame) {
		t.Fatalf("error = %v, want ErrTruncatedRaceFrame", err)
	}
}

func makeGT7Frame(sequence int32, lap int16, velocityX, speed, yawRate float32) []byte {
	frame := make([]byte, GT7PacketSize)
	putUint32(frame, 0, gt7PacketMagic)
	putInt32(frame, 0x70, sequence)
	putInt16(frame, 0x74, lap)
	putFloat32(frame, 0x10, velocityX)
	putFloat32(frame, 0x4C, speed)
	putFloat32(frame, 0x30, yawRate)
	putUint16(frame, 0x8E, 1)
	putInt32(frame, 0x124, 123_456)
	for index, offset := range []int{0x60, 0x64, 0x68, 0x6C} {
		putFloat32(frame, offset, float32(index+20))
	}
	frame[0x158] = 'T'
	frame[0x159] = 'C'
	frame[0x15A] = 'T'
	frame[0x15B] = 'T'
	return frame
}
