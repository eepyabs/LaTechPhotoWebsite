const { BlockList, isIP } = require('node:net');

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

// cloudflared can terminate public HTTPS and forward to Node over local HTTP.
// Only use its headers on a loopback socket, not on direct network requests.
module.exports = function signupConnection(req) {
    const peer = req.socket.remoteAddress;
    const family = isIP(peer);
    if (family && loopback.check(peer, family === 6 ? 'ipv6' : 'ipv4')) {
        const client = req.get('CF-Connecting-IP');
        const protocol = req.get('X-Forwarded-Proto');
        if (isIP(client) && (protocol === 'https' || protocol === 'http')) {
            return { secure: Boolean(req.socket.encrypted) || protocol === 'https', ip: client };
        }
    }
    return { secure: req.secure, ip: req.ip };
};
