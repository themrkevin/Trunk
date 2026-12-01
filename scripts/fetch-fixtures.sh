#!/bin/sh
set -eu

script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repository_root=$(dirname "$script_directory")
fixture_name=GT7_Manual_2026-08-22T12-27-49.race
fixture_source="$repository_root/../RaceEngineer/docs/debug/$fixture_name"
fixture_directory="$repository_root/worker/testdata"

if [ ! -f "$fixture_source" ]; then
	printf 'Golden fixture not found: %s\n' "$fixture_source" >&2
	exit 1
fi

mkdir -p "$fixture_directory"
cp "$fixture_source" "$fixture_directory/$fixture_name"
printf 'Fetched fixture to %s\n' "$fixture_directory/$fixture_name"