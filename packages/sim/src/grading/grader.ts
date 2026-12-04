import { isSameSubnet, matchesPrefix } from '../model/ip';
import type { CheckResult, GradeResult, LabTask, RubricCheck } from '../model/types';
import { canonicalizeInterfaceName, generateRunningConfig } from '../cli/ios-parser';
import { computeRib } from '../engine/router';
import type { NetworkSimulator } from '../engine/simulator';
import { isVlanAllowedOnTrunk } from '../engine/switch';

function evalCheck(sim: NetworkSimulator, check: RubricCheck): CheckResult {
  const points = check.points ?? 10;

  switch (check.type) {
    case 'ping_succeeds': {
      const dev = sim.findDevice(check.fromDevice);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.fromDevice}" not found`,
        };
      }
      const res = sim.ping(dev.id, check.targetIp, 4);
      return {
        id: check.id,
        description: check.description,
        passed: res.success,
        points,
        earned: res.success ? points : 0,
        evidence: res.success
          ? `${dev.name} -> ${check.targetIp}: ${res.received}/${res.sent} replies received`
          : `${dev.name} -> ${check.targetIp} failed (${res.lines[res.lines.length - 1] ?? 'timeout'})`,
        traceCount: res.trace.length,
      };
    }

    case 'ping_fails': {
      const dev = sim.findDevice(check.fromDevice);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.fromDevice}" not found`,
        };
      }
      const res = sim.ping(dev.id, check.targetIp, 2);
      const passed = !res.success && res.received === 0;
      return {
        id: check.id,
        description: check.description,
        passed,
        points,
        earned: passed ? points : 0,
        evidence: passed
          ? `${dev.name} -> ${check.targetIp} is isolated (0/${res.sent} replies)`
          : `${dev.name} -> ${check.targetIp} unexpectedly succeeded (${res.received}/${res.sent} replies)`,
        traceCount: res.trace.length,
      };
    }

    case 'traceroute_hops': {
      const dev = sim.findDevice(check.fromDevice);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.fromDevice}" not found`,
        };
      }
      const res = sim.traceroute(dev.id, check.targetIp, 16);
      const exactMatch =
        res.reached &&
        res.hops.length === check.expectedHops.length &&
        check.expectedHops.every((h, idx) => res.hops[idx] === h);
      return {
        id: check.id,
        description: check.description,
        passed: exactMatch,
        points,
        earned: exactMatch ? points : 0,
        evidence: exactMatch
          ? `Traceroute hops matched [${res.hops.join(' -> ')}]`
          : `Expected hops [${check.expectedHops.join(' -> ')}], got [${res.hops.join(' -> ')}] (reached=${res.reached})`,
        traceCount: res.trace.length,
      };
    }

    case 'dhcp_lease': {
      const dev = sim.findDevice(check.device);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.device}" not found`,
        };
      }
      const eth = dev.interfaces['eth0'];
      if (!eth?.ipv4) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `${dev.name} has no IPv4 address (run "ip dhcp")`,
        };
      }
      if (!eth.dhcpClient) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `${dev.name} has static IP ${eth.ipv4.address}, expected a DHCP lease`,
        };
      }
      if (check.expectedMask && eth.ipv4.mask !== check.expectedMask) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Expected mask ${check.expectedMask}, got ${eth.ipv4.mask}`,
        };
      }
      if (
        check.expectedSubnet &&
        !isSameSubnet(
          eth.ipv4.address,
          check.expectedSubnet,
          check.expectedMask ?? eth.ipv4.mask,
        )
      ) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `IP ${eth.ipv4.address} is outside expected subnet ${check.expectedSubnet}`,
        };
      }
      if (check.expectedGateway && dev.defaultGateway !== check.expectedGateway) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Expected gateway ${check.expectedGateway}, got ${dev.defaultGateway ?? 'none'}`,
        };
      }
      return {
        id: check.id,
        description: check.description,
        passed: true,
        points,
        earned: points,
        evidence: `${dev.name} holds DHCP lease ${eth.ipv4.address}/${eth.ipv4.mask} gw ${dev.defaultGateway ?? 'none'}`,
      };
    }

    case 'vlan_exists': {
      const dev = sim.findDevice(check.device);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.device}" not found`,
        };
      }
      const vlan = dev.vlans[check.vlanId];
      if (!vlan) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `VLAN ${check.vlanId} does not exist on ${dev.name}`,
        };
      }
      if (check.name && vlan.name !== check.name) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `VLAN ${check.vlanId} name is "${vlan.name}", expected "${check.name}"`,
        };
      }
      return {
        id: check.id,
        description: check.description,
        passed: true,
        points,
        earned: points,
        evidence: `VLAN ${check.vlanId} (${vlan.name}) active on ${dev.name}`,
      };
    }

    case 'port_mode': {
      const dev = sim.findDevice(check.device);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.device}" not found`,
        };
      }
      const canon = canonicalizeInterfaceName(dev, [check.port]) ?? check.port;
      const iface = dev.interfaces[canon];
      if (!iface?.switchport) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Switchport ${check.port} not found on ${dev.name}`,
        };
      }
      const sp = iface.switchport;
      if (check.requireUp !== false) {
        const st = sim.getInterfaceLinkStatus(dev.id, canon);
        if (st.status !== 'up') {
          return {
            id: check.id,
            description: check.description,
            passed: false,
            points,
            earned: 0,
            evidence: `${dev.name}:${canon} link is ${st.status}/${st.lineProtocol}`,
          };
        }
      }
      if (sp.mode !== check.mode) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `${dev.name}:${canon} is in ${sp.mode} mode, expected ${check.mode}`,
        };
      }
      if (check.mode === 'access' && check.accessVlan !== undefined && sp.accessVlan !== check.accessVlan) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `${dev.name}:${canon} access VLAN is ${sp.accessVlan}, expected ${check.accessVlan}`,
        };
      }
      if (check.mode === 'trunk') {
        if (check.nativeVlan !== undefined && sp.nativeVlan !== check.nativeVlan) {
          return {
            id: check.id,
            description: check.description,
            passed: false,
            points,
            earned: 0,
            evidence: `${dev.name}:${canon} native VLAN is ${sp.nativeVlan}, expected ${check.nativeVlan}`,
          };
        }
        if (check.allowedVlansContains) {
          const missing = check.allowedVlansContains.filter(
            (v) => !isVlanAllowedOnTrunk(sp, v),
          );
          if (missing.length > 0) {
            return {
              id: check.id,
              description: check.description,
              passed: false,
              points,
              earned: 0,
              evidence: `${dev.name}:${canon} trunk is missing allowed VLAN(s): ${missing.join(', ')}`,
            };
          }
        }
      }
      return {
        id: check.id,
        description: check.description,
        passed: true,
        points,
        earned: points,
        evidence: `${dev.name}:${canon} configured as ${sp.mode}`,
      };
    }

    case 'route_exists': {
      const dev = sim.findDevice(check.device);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.device}" not found`,
        };
      }
      const rib = computeRib(sim, dev);
      const match = rib.find(
        (r) =>
          matchesPrefix(check.destination, r.destination, r.mask) &&
          r.destination === check.destination &&
          r.mask === check.mask &&
          (!check.code || r.code === check.code) &&
          (!check.nextHop || r.nextHop === check.nextHop),
      );
      return {
        id: check.id,
        description: check.description,
        passed: Boolean(match),
        points,
        earned: match ? points : 0,
        evidence: match
          ? `Route ${match.code} ${match.destination}/${match.cidr} via ${match.nextHop ?? match.exitInterface}`
          : `Expected route ${check.code ?? 'any'} ${check.destination} ${check.mask} not found in ${dev.name} RIB`,
      };
    }

    case 'ospf_neighbor': {
      const dev = sim.findDevice(check.device);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.device}" not found`,
        };
      }
      const neighbor = dev.ospfNeighbors.find((n) => n.routerId === check.peerRouterId);
      if (!neighbor) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `${dev.name} has no OSPF neighbor ${check.peerRouterId}`,
        };
      }
      const passed = neighbor.state === check.expectedState;
      return {
        id: check.id,
        description: check.description,
        passed,
        points,
        earned: passed ? points : 0,
        evidence: passed
          ? `${dev.name} neighbor ${check.peerRouterId} is ${neighbor.state} (${neighbor.role})`
          : `${dev.name} neighbor ${check.peerRouterId} is ${neighbor.state}, expected ${check.expectedState}`,
      };
    }

    case 'config_contains': {
      const dev = sim.findDevice(check.device);
      if (!dev) {
        return {
          id: check.id,
          description: check.description,
          passed: false,
          points,
          earned: 0,
          evidence: `Device "${check.device}" not found`,
        };
      }
      const cfg = generateRunningConfig(dev);
      const regex = new RegExp(check.pattern, 'm');
      const passed = regex.test(cfg);
      return {
        id: check.id,
        description: check.description,
        passed,
        points,
        earned: passed ? points : 0,
        evidence: passed
          ? `Config on ${dev.name} matched /${check.pattern}/`
          : `Config on ${dev.name} did not match /${check.pattern}/`,
      };
    }
  }
}

/**
 * Grade a topology against a LabTask.
 *
 * Always executes probes on an isolated snapshot clone of `sim` and tags
 * the returned GradeResult with `sourceRevision` and `isolated: true`.
 */
export function gradeTopology(
  sim: NetworkSimulator,
  task: LabTask,
  sourceRevision = 0,
): GradeResult {
  const clone = sim.clone();
  clone.convergeRouting();

  const checks = task.checks.map((chk) => evalCheck(clone, chk));
  const maxScore = checks.reduce((sum, c) => sum + c.points, 0);
  const score = checks.reduce((sum, c) => sum + c.earned, 0);
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 100) : 100;
  const passed = checks.every((c) => c.passed);

  return {
    passed,
    score,
    maxScore,
    percentage,
    sourceRevision,
    isolated: true,
    checks,
  };
}
