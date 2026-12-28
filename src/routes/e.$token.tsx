import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { resolveEvidenceLink } from "@/lib/evidence-links.functions";

export const Route = createFileRoute("/e/$token")({
  component: EvidenceLinkPage,
});

function EvidenceLinkPage() {
  const { token } = Route.useParams();
  const query = useQuery({
    queryKey: ["public-evidence-link", token],
    queryFn: () => resolveEvidenceLink({ data: { token } }),
    staleTime: 0,
  });

  if (query.isPending) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-4">
        <p className="text-sm text-soft">Loading notice...</p>
      </main>
    );
  }

  if (query.error || !query.data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-4">
        <section className="w-full max-w-md rounded-3xl border border-glass-line bg-glass p-6 text-center shadow-panel">
          <h1 className="font-display text-xl font-bold text-ink">This link has expired</h1>
          <p className="mt-2 text-sm text-soft">Please contact the school.</p>
        </section>
      </main>
    );
  }

  const notice = query.data;
  const goodNews = notice.entryType === "good_deed";

  return (
    <main className="min-h-screen bg-background px-4 py-8">
      <section className="mx-auto w-full max-w-md rounded-3xl border border-glass-line bg-glass p-5 shadow-panel">
        <p className="text-xs font-bold uppercase tracking-[0.12em] text-faint">{notice.schoolName}</p>
        <h1 className="mt-2 font-display text-2xl font-bold text-ink">
          {goodNews ? "Good news!" : "Conduct notice"}
        </h1>
        <p className="mt-2 text-sm text-soft">
          {notice.studentFirstName} · {notice.category ?? "Conduct record"} · {new Date(`${notice.occurredOn}T12:00:00`).toLocaleDateString("en-GB")}
        </p>
        <div className="mt-5 grid gap-3">
          {notice.photoUrls.map((url, index) => (
            <img
              key={url}
              src={url}
              alt={`Evidence photo ${index + 1} for ${notice.studentFirstName}`}
              className="w-full rounded-2xl bg-glass-soft object-contain"
            />
          ))}
        </div>
      </section>
    </main>
  );
}
