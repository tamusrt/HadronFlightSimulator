// Reference harness: drives the flight-software truth plant (Hadron-FSW
// PlantModel/Physics) through the deterministic throttle profile in
// profile() and prints the state as CSV.  validate.mjs runs the JS port
// through the same profile and compares the two.
#include <cstdio>
#include <cstdlib>

#include "HadronFSW/Components/PlantModel/Physics/Simulator.hpp"

using namespace HadronFSW::PlantPhysics;

// Keep in sync with profile() in validate.mjs.
static V5 profile(double t, const State& s) {
    V5 u = V5::Zero();
    // Vertical-speed hold onto the main engine: climb, hold, descend, cut.
    const double up = (Quaternion::dcm(s.q) * s.v).x();
    double climb = 0.0;
    if (t < 4.0) climb = 2.0;
    else if (t < 7.0) climb = 0.0;
    else climb = s.r.x() > 2.5 ? -1.5 : -0.6;
    const bool touchdown = t > 10.0 && s.r.x() < 1.0;  // cut at contact
    if (t >= 0.5 && !touchdown) u[MAIN] = s.m * (9.81 + 1.5 * (climb - up)) / 2224.7;
    // Deterministic PD attitude loop onto the RCS: lean one way, then back.
    V3 ref = V3::Zero();
    if (t >= 2.0 && t < 4.0) ref = V3(0.0, 0.08, -0.05);
    else if (t >= 5.0 && t < 7.0) ref = V3(0.0, -0.08, 0.05);
    else if (t >= 7.0) {  // lean against the drift to null it
        const V3 vPad = Quaternion::dcm(s.q) * s.v;
        auto lim = [](double x) { return x > 0.1 ? 0.1 : (x < -0.1 ? -0.1 : x); };
        ref = V3(0.0, lim(0.6 * vPad.z() / 9.81), lim(-0.6 * vPad.y() / 9.81));
    }
    const V3 theta = Quaternion::toDelta(s.q);
    const V3 tau = 80.0 * (ref - theta) - 50.0 * s.w;
    auto pos = [](double x) { return x > 0.0 ? x / 25.0 : 0.0; };
    u[RCS_PY] = pos(-tau.z()) + pos(tau.x()) * 0.5;
    u[RCS_NY] = pos(tau.z()) + pos(tau.x()) * 0.5;
    u[RCS_PZ] = pos(tau.y()) + pos(-tau.x()) * 0.5;
    u[RCS_NZ] = pos(-tau.y()) + pos(-tau.x()) * 0.5;
    return u;
}

int main(int argc, char** argv) {
    const bool nonlinear = argc < 2 || std::atoi(argv[1]) != 0;
    VehicleParams p;
    p.nonlinearRcs = nonlinear;
    SimulatorConfig c;
    c.wind.speedMph = 10.0;
    c.wind.directionDeg = 30.0;
    c.wind.elevationDeg = 5.0;
    c.wind.noiseStdMph = 0.0;  // the JS port has its own RNG
    Simulator sim(p, c);
    std::printf("t,rx,ry,rz,vx,vy,vz,wx,wy,wz,qw,qx,qy,qz,T0,T1,T2,T3,T4,m,f0,f1,f2,f3,a1,a2,a3,a4\n");
    const int n = static_cast<int>(24.0 / c.tickSec);
    for (int i = 0; i <= n; ++i) {
        if (i % 25 == 0) {
            const State& s = sim.state();
            const auto& f = sim.footLoads();
            const auto& a = sim.valvePositions();
            std::printf("%.3f", sim.time());
            for (double v : {s.r[0], s.r[1], s.r[2], s.v[0], s.v[1], s.v[2], s.w[0], s.w[1], s.w[2], s.q[0], s.q[1],
                             s.q[2], s.q[3], s.T[0], s.T[1], s.T[2], s.T[3], s.T[4], s.m, f[0], f[1], f[2], f[3], a[1],
                             a[2], a[3], a[4]})
                std::printf(",%.12g", v);
            std::printf("\n");
        }
        if (i % 5 == 0) sim.setThrottle(profile(sim.time(), sim.state()));  // 100 Hz
        sim.tick();
    }
}
