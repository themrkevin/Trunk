package extract

import (
	"encoding/binary"
	"errors"
	"testing"
)

func validRaceFileHeaderBytes() []byte {
	data := make([]byte, RaceFileHeaderSize)
	binary.LittleEndian.PutUint32(data[0:4], RaceFileMagic)
	binary.LittleEndian.PutUint16(data[4:6], RaceFileVersion)
	binary.LittleEndian.PutUint16(data[6:8], GT7PacketSize)
	binary.LittleEndian.PutUint16(data[8:10], GT7SampleRate)
	return data
}

func TestParseRaceFileHeader(t *testing.T) {
	header, err := ParseRaceFileHeader(validRaceFileHeaderBytes())
	if err != nil {
		t.Fatalf("ParseRaceFileHeader() error = %v", err)
	}
	if header.Magic != RaceFileMagic || header.Version != RaceFileVersion || header.PacketSize != GT7PacketSize || header.SampleRate != GT7SampleRate {
		t.Fatalf("ParseRaceFileHeader() returned unexpected header: %+v", header)
	}
}

func TestParseRaceFileHeaderRejectsInvalidAndUnsupportedHeaders(t *testing.T) {
	if _, err := ParseRaceFileHeader([]byte{1, 2, 3}); !errors.Is(err, ErrInvalidRaceFileHeader) {
		t.Fatalf("short header error = %v, want ErrInvalidRaceFileHeader", err)
	}

	invalidMagic := validRaceFileHeaderBytes()
	binary.LittleEndian.PutUint32(invalidMagic[0:4], 0xDEADBEEF)
	if _, err := ParseRaceFileHeader(invalidMagic); !errors.Is(err, ErrInvalidRaceFileHeader) {
		t.Fatalf("invalid magic error = %v, want ErrInvalidRaceFileHeader", err)
	}

	unsupported := validRaceFileHeaderBytes()
	binary.LittleEndian.PutUint16(unsupported[6:8], 396)
	if _, err := ParseRaceFileHeader(unsupported); !errors.Is(err, ErrUnsupportedRaceFileHeader) {
		t.Fatalf("unsupported packet size error = %v, want ErrUnsupportedRaceFileHeader", err)
	}
}
