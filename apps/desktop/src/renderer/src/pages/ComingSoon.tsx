import type { Section } from '../sections';

export function ComingSoon({ section }: { section: Section }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-10 text-center">
      <h1 className="text-lg font-semibold">{section.label}</h1>
      <p className="mt-2 max-w-sm text-muted">{section.summary}</p>
      <p className="mt-4 rounded-full border border-line px-3 py-1 text-[11px] text-muted">
        Not built yet · arrives in milestone {section.milestone}
      </p>
    </div>
  );
}
