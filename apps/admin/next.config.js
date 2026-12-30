/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Command Center and Live Operations are now one dashboard.
  async redirects() {
    return [
      { source: '/live', destination: '/', permanent: false },
      // Catalog only held car rental and experiences, which are not offered.
      { source: '/catalog', destination: '/', permanent: false },
      // Hidden until the apps support them.
      { source: '/referrals', destination: '/', permanent: false },
      { source: '/vip', destination: '/', permanent: false },
    ];
  },
};
module.exports = nextConfig;
