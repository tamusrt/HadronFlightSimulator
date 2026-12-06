#!/usr/bin/env bash
# Builds the reference harness against the flight-software truth plant.
#   FSW=/path/to/Hadron-FSW EIGEN=/path/to/eigen tools/reference/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
FSW="${FSW:-$HOME/Documents/SRT/Hadron-FSW}"
EIGEN="${EIGEN:-/usr/include/eigen3}"
phys="$FSW/HadronFSW/Components/PlantModel/Physics"
g++ -O2 -std=c++17 -I"$FSW" -I"$EIGEN" "$here/harness.cpp" \
  "$phys"/{Vehicle,Dynamics,Environment,Contact,ServoActuator,Integrator,Simulator,Quaternion,Sensors}.cpp \
  -o "$here/harness"
echo "built $here/harness"
