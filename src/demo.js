/** Containers made on the demo's Templates page. They last until NEXUS restarts. */
export const demoGuests = [];

export function demoOverview() {
  const now = Math.floor(Date.now() / 1000);
  return {
    connected: true,
    demo: true,
    version: { version: '9.x (illustrative)', release: 'demo' },
    fetchedAt: new Date().toISOString(),
    nodes: [{
      node: 'prodesk', status: 'online', cpu: 0.18, maxcpu: 8, uptime: 9 * 86400,
      details: { cpu: 0.18, cpuinfo: { model: 'Intel(R) Core(TM) i7-6700 CPU @ 3.40GHz', sockets: 1, cores: 4, cpus: 8 }, memory: { used: 6.4 * 1024 ** 3, total: 16 * 1024 ** 3 }, rootfs: { used: 36 * 1024 ** 3, total: 220 * 1024 ** 3 }, loadavg: ['0.42', '0.38', '0.29'], uptime: 9 * 86400 },
    }],
    resources: [
      { id: 'qemu/100', type: 'qemu', vmid: 100, name: 'Ubuntu-Lab', node: 'prodesk', status: 'running', template: 0, cpu: 0.13, maxcpu: 2, mem: 1.2 * 1024 ** 3, maxmem: 2 * 1024 ** 3, disk: 0, maxdisk: 32 * 1024 ** 3, uptime: 5 * 86400 },
      { id: 'lxc/201', type: 'lxc', vmid: 201, name: 'nas-fileserver', node: 'prodesk', status: 'running', template: 0, cpu: 0.05, maxcpu: 1, mem: 320 * 1024 ** 2, maxmem: 512 * 1024 ** 2, disk: 3.1 * 1024 ** 3, maxdisk: 8 * 1024 ** 3, uptime: 9 * 86400 },
      { id: 'lxc/202', type: 'lxc', vmid: 202, name: 'docker-services', node: 'prodesk', status: 'running', template: 0, cpu: 0.22, maxcpu: 4, mem: 2.7 * 1024 ** 3, maxmem: 4 * 1024 ** 3, disk: 9.5 * 1024 ** 3, maxdisk: 19 * 1024 ** 3, uptime: 7 * 86400 },
      { id: 'lxc/203', type: 'lxc', vmid: 203, name: 'network-tools', node: 'prodesk', status: 'stopped', template: 0, cpu: 0, maxcpu: 1, mem: 0, maxmem: 512 * 1024 ** 2, disk: 1.2 * 1024 ** 3, maxdisk: 4 * 1024 ** 3, uptime: 0 },
      ...demoGuests,
      { id: 'storage/prodesk/local-lvm', type: 'storage', storage: 'local-lvm', node: 'prodesk', plugintype: 'lvmthin', typeLabel: 'SSD test pool', content: 'images,rootdir', status: 'available', disk: 74 * 1024 ** 3, maxdisk: 220 * 1024 ** 3, used: 74 * 1024 ** 3, total: 220 * 1024 ** 3 },
    ],
    tasks: [
      { node: 'prodesk', type: 'vzdump', id: '201', upid: 'UPID:prodesk:00000000:00000000:00000000:vzdump:201:root@pam:', user: 'root@pam', status: 'OK', starttime: now - 2400, endtime: now - 2200 },
      { node: 'prodesk', type: 'aptupdate', id: 'host', upid: 'UPID:prodesk:00000001:00000001:00000001:aptupdate::root@pam:', user: 'root@pam', status: 'OK', starttime: now - 86000, endtime: now - 85800 },
      { node: 'prodesk', type: 'vzstart', id: '202', upid: 'UPID:prodesk:00000002:00000002:00000002:vzstart:202:root@pam:', user: 'root@pam', status: 'OK', starttime: now - 172000, endtime: now - 171950 },
    ],
  };
}
