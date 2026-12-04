import { describe, expect, test } from 'bun:test';
import {
  broadcastOf,
  cidrToMask,
  ipCompare,
  isSameSubnet,
  isUsableHostIp,
  isValidIp,
  isValidMask,
  maskToCidr,
  networkOf,
  wildcardMatch,
} from '../src/model/ip';

describe('IPv4 math utilities', () => {
  test('validates IPv4 addresses and subnet masks', () => {
    expect(isValidIp('192.168.10.1')).toBe(true);
    expect(isValidIp('256.0.0.1')).toBe(false);
    expect(isValidIp('10.0.0')).toBe(false);
    expect(isValidIp('10.01.0.1')).toBe(false);

    expect(isValidMask('255.255.255.0')).toBe(true);
    expect(isValidMask('255.255.255.252')).toBe(true);
    expect(isValidMask('0.0.0.0')).toBe(true);
    expect(isValidMask('255.0.255.0')).toBe(false);
  });

  test('computes CIDR, network, broadcast, and host usability', () => {
    expect(maskToCidr('255.255.255.192')).toBe(26);
    expect(cidrToMask(26)).toBe('255.255.255.192');
    expect(networkOf('192.168.1.77', '255.255.255.192')).toBe('192.168.1.64');
    expect(broadcastOf('192.168.1.77', '255.255.255.192')).toBe('192.168.1.127');

    expect(isSameSubnet('192.168.1.65', '192.168.1.126', '255.255.255.192')).toBe(true);
    expect(isSameSubnet('192.168.1.65', '192.168.1.129', '255.255.255.192')).toBe(false);

    expect(isUsableHostIp('192.168.1.64', '255.255.255.192')).toBe(false);
    expect(isUsableHostIp('192.168.1.65', '255.255.255.192')).toBe(true);
    expect(isUsableHostIp('192.168.1.127', '255.255.255.192')).toBe(false);
  });

  test('wildcard matching and IP ordering', () => {
    expect(wildcardMatch('10.1.2.5', '10.1.2.0', '0.0.0.3')).toBe(false);
    expect(wildcardMatch('10.1.2.2', '10.1.2.0', '0.0.0.3')).toBe(true);
    expect(wildcardMatch('172.16.44.9', '172.16.0.0', '0.0.255.255')).toBe(true);
    expect(ipCompare('10.0.0.1', '10.0.0.2')).toBe(-1);
    expect(ipCompare('10.0.0.10', '10.0.0.2')).toBe(1);
  });
});
