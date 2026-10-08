/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Docker 部署用：产物自带 node_modules 裁剪，next start 免装依赖。
  // 本地 Windows 默认关闭（standalone 需要创建符号链接权限），Dockerfile 中 BUILD_STANDALONE=1 开启。
  output: process.env.BUILD_STANDALONE === '1' ? 'standalone' : undefined,
};
module.exports = nextConfig;
