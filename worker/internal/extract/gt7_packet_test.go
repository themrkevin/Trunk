package extract

import (
	"encoding/binary"
	"math"
	"testing"
)

func TestParseGT7PacketMatchesTelemetryKitFields(t *testing.T) {
	data := make([]byte, GT7PacketSize)
	putUint32(data, 0x00, gt7PacketMagic)
	putFloat32(data, 0x04, 1.25)
	putFloat32(data, 0x10, -2.5)
	putFloat32(data, 0x4C, 50.0)
	putInt16(data, 0x74, 3)
	putInt16(data, 0x76, 10)
	putInt32(data, 0x78, 82_450)
	putInt32(data, 0x80, 12_345)
	putInt16(data, 0x8C, 2)
	putUint16(data, 0x8E, 0x0019)
	data[0x90] = 0x54
	data[0x91] = 255
	data[0x92] = 0
	putInt32(data, 0x124, 123_456)
	data[0x158] = 'T'
	data[0x159] = 'C'
	data[0x15A] = 'D'
	data[0x15B] = 'T'

	packet, err := ParseGT7Packet(data)
	if err != nil {
		t.Fatalf("ParseGT7Packet() error = %v", err)
	}
	if packet.Magic != gt7PacketMagic || packet.Position[0] != 1.25 || packet.Velocity[0] != -2.5 {
		t.Fatalf("kinematics did not decode correctly: %+v", packet)
	}
	if packet.SpeedMetersPerSecond != 50 || packet.SpeedKmh != 180 || math.Abs(float64(packet.SpeedMph-111.847)) > 0.001 {
		t.Fatalf("speed did not decode correctly: %+v", packet)
	}
	if packet.CurrentLapNumber != 3 || packet.TotalLaps != 10 || !packet.HasBestLapTime || packet.BestLapTimeSeconds != 82.45 {
		t.Fatalf("lap metadata did not decode correctly: %+v", packet)
	}
	if !packet.HasSessionTime || packet.SessionTimeMilliseconds != 12_345 || packet.RacePosition != 2 {
		t.Fatalf("session metadata did not decode correctly: %+v", packet)
	}
	if packet.Gear != 4 || packet.SuggestedGear != 5 || packet.Throttle != 1 || packet.Brake != 0 {
		t.Fatalf("driver inputs did not decode correctly: %+v", packet)
	}
	if !packet.IsCarOnTrack || packet.IsGamePaused || packet.IsLoading || packet.Phase != PhaseDriving {
		t.Fatalf("session flags did not decode correctly: %+v", packet)
	}
	if !packet.HasCarCode || packet.CarCode != 123_456 || packet.SurfaceTypes != [4]byte{'T', 'C', 'D', 'T'} {
		t.Fatalf("extended channels did not decode correctly: %+v", packet)
	}
}

func TestParseGT7PacketMapsSentinelsAndPhases(t *testing.T) {
	data := make([]byte, GT7PacketSize)
	putInt32(data, 0x78, -1)
	putInt32(data, 0x7C, -1)
	putInt32(data, 0x80, -1)
	putInt32(data, 0x124, -1)
	putUint16(data, 0x8E, 0x0013)

	packet, err := ParseGT7Packet(data)
	if err != nil {
		t.Fatalf("ParseGT7Packet() error = %v", err)
	}
	if packet.HasBestLapTime || packet.HasLastLapTime || packet.HasSessionTime || packet.HasCarCode {
		t.Fatalf("sentinels should be reported as absent: %+v", packet)
	}
	if packet.Phase != PhasePaused {
		t.Fatalf("phase = %q, want %q", packet.Phase, PhasePaused)
	}

	putUint16(data, 0x8E, 0x0005)
	packet, err = ParseGT7Packet(data)
	if err != nil {
		t.Fatalf("ParseGT7Packet() error = %v", err)
	}
	if packet.Phase != PhaseLoading {
		t.Fatalf("phase = %q, want %q", packet.Phase, PhaseLoading)
	}
}

func TestParseGT7PacketRejectsShortFrames(t *testing.T) {
	if _, err := ParseGT7Packet(make([]byte, int(GT7PacketSize)-1)); err != ErrInvalidGT7PacketSize {
		t.Fatalf("error = %v, want ErrInvalidGT7PacketSize", err)
	}
}

func putUint16(data []byte, offset int, value uint16) {
	binary.LittleEndian.PutUint16(data[offset:offset+2], value)
}

func putInt16(data []byte, offset int, value int16) {
	putUint16(data, offset, uint16(value))
}

func putUint32(data []byte, offset int, value uint32) {
	binary.LittleEndian.PutUint32(data[offset:offset+4], value)
}

func putInt32(data []byte, offset int, value int32) {
	putUint32(data, offset, uint32(value))
}

func putFloat32(data []byte, offset int, value float32) {
	putUint32(data, offset, math.Float32bits(value))
}
