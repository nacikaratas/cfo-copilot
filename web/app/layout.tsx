import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'cfo-copilot · Ledgerline',
  description: 'AI CFO copilot over MCP: ledger, inventory, reconciliation, fraud and procurement in one conversation',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
