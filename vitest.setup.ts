// Ensure local loopback HTTP tests (127.0.0.1) bypass system proxy variables (e.g. Clash/Mihomo)
const noProxy = [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(",");
process.env.NO_PROXY = noProxy;
process.env.no_proxy = noProxy;
