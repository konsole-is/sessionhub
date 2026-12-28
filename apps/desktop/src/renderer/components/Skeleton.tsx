import styles from './Skeleton.module.css';

/** A gray shape in the place of a text that loads. `width` is a CSS length. */
export const Skeleton = ({ width }: { width: string }) => (
  <span className={styles.skeleton} style={{ width }} aria-hidden="true" />
);

/** Shapes in the place of rows that load, one for each of `widths`. `label` says what loads. */
export const SkeletonRows = ({ label, widths }: { label: string; widths: string[] }) => (
  <div className={styles.rows} role="status" aria-label={label}>
    {widths.map((width, index) => (
      <Skeleton key={index} width={width} />
    ))}
  </div>
);
