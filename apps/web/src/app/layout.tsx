import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'LLM Console - 大模型应用外围控制台',
  description: '租户 API Key · 供应商与模型字典 · Playground · Token 用量与配额',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
