/**
 * Demo lab practicals (from LabTrack's seed): the steps teachers publish, and the terminal output
 * a student's screenshot shows for each step. Demo data only.
 */
import type { ShotStyle } from './terminal-shot.js';

export interface PracticalDef {
  title: string;
  objective: string;
  instructions: string;
  steps: { key: string; title: string; instructions: string; expectedOutput: string }[];
  shotStyle: ShotStyle;
  /** Terminal lines per step key for a student with username `u` and index `n` in the class. */
  lines: (u: string, n: number) => Record<string, string[]>;
}

export const OS01: PracticalDef = {
  title: 'Operating Systems Lab — Practical 01',
  objective: 'Learn basic Linux commands.',
  instructions:
    'Work in a Linux terminal (lab machine, WSL or a VM). For every step, run the command exactly as described and capture a screenshot where both the command and its output are visible. Tick the step once you have checked your output against the expected output.',
  steps: [
    { key: 't1', title: 'Display the current working directory using pwd', instructions: 'Open a terminal and run pwd. Take a screenshot that shows the command and its output.', expectedOutput: '/home/<your-username>' },
    { key: 't2', title: 'Create a directory named lab1', instructions: 'Run mkdir lab1, then move into it with cd lab1. Run pwd again to confirm where you are.', expectedOutput: '/home/<your-username>/lab1' },
    { key: 't3', title: 'Create a text file using touch', instructions: 'Inside lab1, run touch notes.txt to create an empty file, then run ls.', expectedOutput: 'notes.txt' },
    { key: 't4', title: 'Display files using ls', instructions: 'Run ls -l to list the contents of lab1 with details (permissions, owner, size, date).', expectedOutput: '-rw-r--r-- 1 <user> <user> 0 <date> notes.txt' },
    { key: 't5', title: 'Delete the created file using rm', instructions: 'Run rm notes.txt, then run ls again to confirm the file is gone.', expectedOutput: 'ls prints nothing — the lab1 directory is empty.' },
  ],
  shotStyle: { style: 'linux', cwd: '~/lab1' },
  lines: (u) => ({
    t1: ['$ pwd', `/home/${u}`],
    t2: ['$ mkdir lab1', '$ cd lab1', '$ pwd', `/home/${u}/lab1`],
    t3: ['$ touch notes.txt', '$ ls', 'notes.txt'],
    t4: ['$ ls -l', 'total 0', `-rw-r--r-- 1 ${u} ${u} 0 Nov 27 10:14 notes.txt`],
    t5: ['$ rm notes.txt', '$ ls'],
  }),
};

/** Computer Networks — Session 1 of github.com/vidyaasagaar/cn: small-office connectivity troubleshooting. */
export const CN01: PracticalDef = {
  title: 'Computer Networks Lab — Practical 01',
  objective: 'Diagnose a small-office connectivity problem using Windows network configuration and troubleshooting commands.',
  instructions:
    'Scenario: an office has a router, a switch, six desktops, a printer and a Wi-Fi access point. One Windows computer cannot open websites while other computers appear to work.\n\n'
    + 'Work through the systematic method on a Windows lab computer: check the configuration, test the local stack, then the LAN, then outside the LAN, then DNS, then the route. Open Command Prompt and screenshot each command together with its output. Use your own gateway address wherever the notes show 192.168.10.1.\n\n'
    + 'Reference: Session 1 notes — Network Hardware & Connectivity Troubleshooting (github.com/vidyaasagaar/cn).',
  steps: [
    { key: 'c1', title: 'Inspect the IP configuration with ipconfig /all', instructions: 'Run ipconfig /all. Note the IPv4 address, subnet mask, default gateway, DNS servers and whether DHCP is enabled.', expectedOutput: 'DHCP Enabled . . . : Yes\nIPv4 Address. . . : 192.168.x.x(Preferred)\nSubnet Mask . . . : 255.255.255.0\nDefault Gateway . : 192.168.x.1\nDNS Servers . . . : <DNS server IP>' },
    { key: 'c2', title: 'Test the local TCP/IP stack', instructions: 'Run ping 127.0.0.1 (the loopback address).', expectedOutput: 'Reply from 127.0.0.1: bytes=32 time<1ms TTL=128\nPackets: Sent = 4, Received = 4, Lost = 0 (0% loss)' },
    { key: 'c3', title: 'Test the LAN by pinging the default gateway', instructions: 'Run ping <default-gateway-IP> using the gateway from step 1.', expectedOutput: 'Reply from <gateway-IP>: bytes=32 time=1ms TTL=64\nLost = 0 (0% loss)' },
    { key: 'c4', title: 'Test outside the LAN', instructions: 'Run ping 8.8.8.8. Remember that a failed ping does not always mean a host is down — firewalls may block ICMP.', expectedOutput: 'Reply from 8.8.8.8: bytes=32 time=<n>ms TTL=<n>' },
    { key: 'c5', title: 'Test DNS name resolution with nslookup', instructions: 'Run nslookup example.com and note which DNS server answered.', expectedOutput: 'Server:  <your DNS server>\nName:    example.com\nAddresses:  <IPv6 / IPv4 addresses>' },
    { key: 'c6', title: 'Trace the route with tracert', instructions: 'Run tracert example.com. The first hop should be your default gateway.', expectedOutput: 'Tracing route to example.com [<IP>]\n  1    <1 ms  ...  <gateway-IP>\n  ...\nTrace complete.' },
    { key: 'c7', title: 'Inspect IP-to-MAC mappings with arp -a', instructions: 'Run arp -a and find the entry for your default gateway. In your observation, explain which test would fail if DNS were misconfigured.', expectedOutput: 'Interface: <your-IP> --- 0x<n>\n  Internet Address   Physical Address    Type\n  <gateway-IP>       xx-xx-xx-xx-xx-xx   dynamic' },
  ],
  shotStyle: { style: 'windows' },
  lines: (_u, n) => {
    const ip = `192.168.10.${20 + (n % 200)}`;
    const reply = (host: string, t: string, ttl: number) => [0, 1, 2, 3].map(() => `Reply from ${host}: bytes=32 ${t} TTL=${ttl}`);
    const stats = (host: string) => ['', `Ping statistics for ${host}:`, '    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),'];
    return {
      c1: ['$ ipconfig /all', '', 'Wireless LAN adapter Wi-Fi:', '', '   DHCP Enabled. . . . . . . . . . . : Yes', `   IPv4 Address. . . . . . . . . . . : ${ip}(Preferred)`, '   Subnet Mask . . . . . . . . . . . : 255.255.255.0', '   Default Gateway . . . . . . . . . : 192.168.10.1', '   DHCP Server . . . . . . . . . . . : 192.168.10.1', '   DNS Servers . . . . . . . . . . . : 192.168.10.1'],
      c2: ['$ ping 127.0.0.1', '', 'Pinging 127.0.0.1 with 32 bytes of data:', ...reply('127.0.0.1', 'time<1ms', 128), ...stats('127.0.0.1')],
      c3: ['$ ping 192.168.10.1', '', 'Pinging 192.168.10.1 with 32 bytes of data:', ...reply('192.168.10.1', 'time=2ms', 64), ...stats('192.168.10.1')],
      c4: ['$ ping 8.8.8.8', '', 'Pinging 8.8.8.8 with 32 bytes of data:', ...reply('8.8.8.8', 'time=18ms', 117), ...stats('8.8.8.8')],
      c5: ['$ nslookup example.com', 'Server:  router.local', 'Address:  192.168.10.1', '', 'Non-authoritative answer:', 'Name:    example.com', 'Addresses:  2600:1406:3a00:21::173e:2e65', '          23.192.228.80'],
      c6: ['$ tracert example.com', '', 'Tracing route to example.com [23.192.228.80]', 'over a maximum of 30 hops:', '', '  1     2 ms     1 ms     1 ms  192.168.10.1', '  2     9 ms     8 ms     9 ms  10.20.0.1', '  3    14 ms    13 ms    15 ms  103.21.44.9', '  4    19 ms    18 ms    19 ms  23.192.228.80', '', 'Trace complete.'],
      c7: ['$ arp -a', '', `Interface: ${ip} --- 0x7`, '  Internet Address      Physical Address      Type', '  192.168.10.1          a4-91-b1-3c-22-10     dynamic', '  192.168.10.40         3c-52-82-7e-91-0a     dynamic', '  192.168.10.255        ff-ff-ff-ff-ff-ff     static'],
    };
  },
};

/** Computer Networks — Session 2 of github.com/vidyaasagaar/cn: UDP/TCP DNS client-server in Python. */
export const CN02: PracticalDef = {
  title: 'Computer Networks Lab — Practical 02',
  objective: 'Build and test a multi-threaded DNS client-server application using UDP and TCP sockets in Python.',
  instructions:
    'Use the session-2 code from github.com/vidyaasagaar/cn (Python 3.10+, standard library only). Open two terminals in the session-2 folder: keep the server running in the first and run client commands in the second.\n\n'
    + 'The server listens on 127.0.0.1:8053 and resolves names from dns_records.json first, then the in-memory TTL cache, then (optionally) the OS resolver. Screenshot each command with its full output.',
  steps: [
    { key: 'd1', title: 'Start the DNS server on UDP and TCP', instructions: 'In terminal 1 run python dns_server.py (default: --host 127.0.0.1 --port 8053 --protocol both).', expectedOutput: '[hh:mm:ss] DNS server listening on 127.0.0.1:8053 (protocol=BOTH, upstream=True)' },
    { key: 'd2', title: 'Resolve an A record over UDP', instructions: 'In terminal 2 run python dns_client.py --domain web.local --type A --protocol udp', expectedOutput: 'Domain      : web.local\nRecord Type : A\nStatus      : NOERROR\nSource      : LOCAL\nResolved IP : 192.168.1.20, 192.168.1.21' },
    { key: 'd3', title: 'Resolve an AAAA (IPv6) record', instructions: 'Run python dns_client.py --domain server.local --type AAAA', expectedOutput: 'Domain      : server.local\nRecord Type : AAAA\nStatus      : NOERROR\nResolved IP : fd00::10' },
    { key: 'd4', title: 'Follow a CNAME alias over TCP', instructions: 'Run python dns_client.py --domain cdn.local --type ANY --protocol tcp and explain the CNAME chain.', expectedOutput: 'Status      : NOERROR\nCNAME Chain : web.local\nRecords     :\n  CNAME -> web.local\n  A     -> 192.168.1.20, 192.168.1.21\n  AAAA  -> fd00::20' },
    { key: 'd5', title: 'Observe the TTL cache', instructions: 'Run the web.local query from step 2 again within 60 seconds. Compare the Source field and the server log.', expectedOutput: 'Source      : CACHE\nServer log: UDP 127.0.0.1:<port> | web.local (A) -> NOERROR [CACHE] 192.168.1.20, 192.168.1.21' },
    { key: 'd6', title: 'Query a domain that does not exist', instructions: 'Restart the server with python dns_server.py --no-upstream, then run python dns_client.py --domain missing.local', expectedOutput: 'Domain      : missing.local\nStatus      : NXDOMAIN' },
    { key: 'd7', title: 'Run the unit and socket test suite', instructions: 'Stop the server and run python -m unittest discover -v', expectedOutput: 'Ran 9 tests in <n>s\n\nOK' },
  ],
  shotStyle: { style: 'linux', cwd: '~/cn' },
  lines: () => {
    const res = (domain: string, type: string, source: string, extra: string[]) => [`Domain      : ${domain}`, `Record Type : ${type}`, 'Status      : NOERROR', `Source      : ${source}`, ...extra];
    return {
      d1: ['$ python dns_server.py', '[10:02:11] DNS server listening on 127.0.0.1:8053 (protocol=BOTH, upstream=True)', '[10:03:40] UDP 127.0.0.1:53122 | web.local (A) -> NOERROR [LOCAL] 192.168.1.20, 192.168.1.21'],
      d2: ['$ python dns_client.py --domain web.local --type A --protocol udp', ...res('web.local', 'A', 'LOCAL', ['TTL         : 60s', 'Latency     : 2.24 ms', 'Resolved IP : 192.168.1.20, 192.168.1.21'])],
      d3: ['$ python dns_client.py --domain server.local --type AAAA', ...res('server.local', 'AAAA', 'LOCAL', ['TTL         : 120s', 'Latency     : 1.62 ms', 'Resolved IP : fd00::10'])],
      d4: ['$ python dns_client.py --domain cdn.local --type ANY --protocol tcp', ...res('cdn.local', 'ANY', 'LOCAL', ['TTL         : 60s', 'Latency     : 2.87 ms', 'CNAME Chain : web.local', 'Records     :', '  CNAME -> web.local', '  A     -> 192.168.1.20, 192.168.1.21', '  AAAA  -> fd00::20'])],
      d5: ['$ python dns_client.py --domain web.local --type A --protocol udp', ...res('web.local', 'A', 'CACHE', ['TTL         : 60s', 'Latency     : 0.91 ms', 'Resolved IP : 192.168.1.20, 192.168.1.21'])],
      d6: ['$ python dns_client.py --domain missing.local', 'Domain      : missing.local', 'Record Type : A', 'Status      : NXDOMAIN', "Error       : Domain 'missing.local' not found."],
      d7: ['$ python -m unittest discover -v',
        'test_cache_hit_and_ttl_expiration (test_dns_app.TestDNSResolver) ... ok',
        'test_error_statuses_and_cname_loop (test_dns_app.TestDNSResolver) ... ok',
        'test_local_records_and_cname_resolution (test_dns_app.TestDNSResolver) ... ok',
        'test_upstream_fallback_mocked (test_dns_app.TestDNSResolver) ... ok',
        'test_concurrent_clients (test_dns_app.TestDNSSocketIntegration) ... ok',
        'test_plain_text_raw_socket_queries (test_dns_app.TestDNSSocketIntegration) ... ok',
        'test_udp_and_tcp_queries (test_dns_app.TestDNSSocketIntegration) ... ok',
        'test_decode_json_and_plain_text_requests (test_dns_app.TestProtocolHelpers) ... ok',
        'test_domain_normalization_and_validation (test_dns_app.TestProtocolHelpers) ... ok',
        '----------------------------------------------------------------------', 'Ran 9 tests in 1.137s', '', 'OK'],
    };
  },
};
