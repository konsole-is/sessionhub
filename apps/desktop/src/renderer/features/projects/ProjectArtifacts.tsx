import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProjectFile } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import overview from '../overview/Overview.module.css';
import { ProjectFilePage } from './ProjectFilePage.tsx';
import type { ProjectContext } from './ProjectLinks.tsx';
import { requestProjectFile } from './pickProjectFile.ts';
import styles from './ProjectReview.module.css';

export function ProjectArtifacts({ context }: { context: ProjectContext }) {
  const { design, author, projectId, openFile } = context;
  const client = useQueryClient();
  const action = useAction();
  const latest = new Map<string, ProjectFile>();
  for (const file of design.files) {
    if ((latest.get(file.id)?.version ?? 0) < file.version) latest.set(file.id, file);
  }
  function share(file?: ProjectFile) {
    void action.run(async () => {
      const path = await requestProjectFile();
      if (!path) return;
      try {
        await request('projects.share', {
          projectId,
          path,
          ...(file && { fileId: file.id, expectedVersion: file.version }),
        });
      } finally {
        await client.invalidateQueries({ queryKey: keys.project(projectId) });
      }
    });
  }
  return (
    <section className={styles.block}>
      <div className={styles.between}>
        <h2 className={overview.heading}>Artifacts</h2>
        <Button size="sm" onClick={() => share()} disabled={action.busy}>
          Share file
        </Button>
      </div>
      <p className={overview.muted}>
        Shared files are background material. Check Design for current requirements.
      </p>
      {[...latest.values()].map((file) => (
        <div key={file.id} className={styles.item}>
          <button type="button" className={styles.link} onClick={() => openFile(file)}>
            {file.name} · v{file.version}
          </button>
          <div className={overview.muted}>
            {author(file)} · {new Date(file.at).toLocaleString()}
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => share(file)}
            disabled={action.busy}
            aria-label={'Share new version of ' + file.name}
          >
            Share new version
          </Button>
        </div>
      ))}
      <ErrorText error={action.error} />
    </section>
  );
}

export function SharedFile({
  file,
  project,
  context,
  onClose,
}: {
  file: ProjectFile;
  project: string;
  context: ProjectContext;
  onClose: () => void;
}) {
  const { projectId, design, author, openFile } = context;
  const versions = design.files
    .filter((v) => v.id === file.id)
    .sort((a, b) => b.version - a.version);
  const preview = useQuery({
    queryKey: ['project-file', projectId, file.id, file.version],
    queryFn: () => request('projects.file', { projectId, fileId: file.id, version: file.version }),
    retry: false,
    gcTime: 0,
  });
  const markdown = /\.(?:md|markdown|mdx)$/i.test(file.name);
  const content = preview.data && 'content' in preview.data ? preview.data.content : undefined;
  const saved = preview.data && 'path' in preview.data ? preview.data : undefined;
  return (
    <ProjectFilePage
      project={project}
      onClose={onClose}
      file={{
        title: file.name,
        path: file.name,
        note:
          'Version ' +
          file.version +
          ' · Shared by ' +
          author(file) +
          ' · ' +
          new Date(file.at).toLocaleString() +
          ' · ' +
          file.size.toLocaleString() +
          ' bytes',
        body: markdown ? (content ?? '') : '',
      }}
    >
      {versions.length > 1 && (
        <label>
          File version{' '}
          <select
            className={styles.select}
            value={file.version}
            onChange={(event) => {
              const selected = versions.find((v) => v.version === Number(event.target.value));
              if (selected) openFile(selected);
            }}
          >
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                v{v.version} · {v.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {preview.isPending && <p>Loading file…</p>}
      {preview.error && <ErrorText error={preview.error.message} />}
      {saved && (
        <>
          <p>
            {saved.reason === 'large'
              ? 'This file is too large to preview.'
              : 'Only UTF-8 text files can be previewed.'}
          </p>
          <Button size="sm" onClick={() => void bridge().openPath(saved.path)}>
            Show in folder
          </Button>
          <p className={styles.label}>{saved.path}</p>
        </>
      )}
      {content && !markdown && <pre className={styles.code}>{content}</pre>}
      {content === '' && <p>Empty file</p>}
    </ProjectFilePage>
  );
}
