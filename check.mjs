// Exits with 0 when this Node.js is new enough to run the relay.
const [a, b] = process.versions.node.split('.').map(Number);
process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1);
