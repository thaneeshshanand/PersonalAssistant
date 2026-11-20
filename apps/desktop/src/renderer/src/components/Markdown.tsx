import ReactMarkdown, { type Components } from 'react-markdown';

/**
 * Renders the assistant's reply. Model output is untrusted, so:
 *  - raw HTML in the text is dropped, never rendered;
 *  - images are removed (loading one would be a way to send data out);
 *  - links are shown as text with their address, and are not clickable.
 *
 * The lettering has a single weight, so headings are set larger and bold text
 * is marked with a highlighter rather than made heavier.
 */
const components: Components = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-2 list-disc pl-6 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 list-decimal pl-6 last:mb-0">{children}</ol>,
  li: ({ children }) => <li className="mb-0.5">{children}</li>,
  h1: ({ children }) => <p className="mb-2 mt-3 text-xl first:mt-0">{children}</p>,
  h2: ({ children }) => <p className="mb-2 mt-3 text-lg first:mt-0">{children}</p>,
  h3: ({ children }) => <p className="mb-1 mt-2 text-lg first:mt-0">{children}</p>,
  strong: ({ children }) => <strong className="marker font-normal">{children}</strong>,
  code: ({ children }) => <code className="rounded bg-line/40 px-1 py-0.5">{children}</code>,
  pre: ({ children }) => (
    <pre className="mb-2 overflow-x-auto rounded-md border border-dashed border-line p-3 font-mono text-sm">{children}</pre>
  ),
  blockquote: ({ children }) => <blockquote className="mb-2 border-l-2 border-line pl-3 text-muted">{children}</blockquote>,
  hr: () => <hr className="my-3 border-dashed border-line" />,
  a: ({ children, href }) => (
    <span>
      {children}
      {href ? <span className="text-muted"> ({href})</span> : null}
    </span>
  ),
};

export function Markdown({ text }: { text: string }) {
  return (
    <div className="selectable">
      <ReactMarkdown skipHtml disallowedElements={['img']} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
