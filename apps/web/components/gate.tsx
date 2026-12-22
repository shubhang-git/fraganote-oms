export const Gate = ({ title, sub, children }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) => (
  <main className="grid min-h-dvh place-items-center p-4"><div className="w-full max-w-md">
    <p className="mb-6 flex items-center gap-2 font-semibold"><img src="/icon.svg" alt="" className="size-6" />Fraganote OMS</p>
    <div className="card p-6"><h1 className="text-xl font-semibold">{title}</h1>{sub && <p className="mt-1 text-muted">{sub}</p>}<div className="mt-5">{children}</div></div>
  </div></main>
);
