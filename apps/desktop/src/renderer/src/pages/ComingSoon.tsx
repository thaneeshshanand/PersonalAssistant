import type { Section } from '../sections';

export function ComingSoon({ section }: { section: Section }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-10 text-center">
      <h1 className="page-title">{section.label}</h1>
      <p className="mt-3 max-w-sm text-muted">{section.summary}</p>
      <p className="tag mt-4" data-tone="low">
        Not built yet · arrives in milestone {section.milestone}
      </p>
    </div>
  );
}
