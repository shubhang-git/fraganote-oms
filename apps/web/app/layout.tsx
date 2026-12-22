import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './globals.css';
import type { Metadata } from 'next';
import { Messages } from '@/components/ui';

export const metadata: Metadata = { title: 'Fraganote OMS', description: 'Orders, stock and warehouses' };
const theme = `try{var t=localStorage.getItem('theme');document.documentElement.dataset.theme=t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}`;

export default function Root({ children }: { children: React.ReactNode }) {
  return <html lang="en-IN" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: theme }} /></head><body><Messages>{children}</Messages></body></html>;
}
