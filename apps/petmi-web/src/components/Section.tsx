import type { HTMLAttributes, ReactNode } from 'react';

type SectionProps = HTMLAttributes<HTMLElement> & {
  id?: string;
  children: ReactNode;
  className?: string;
  containerClassName?: string;
};

export function Section({
  id,
  children,
  className = '',
  containerClassName = '',
  ...rest
}: SectionProps) {
  return (
    <section id={id} className={`pm-section ${className}`.trim()} {...rest}>
      <div className={`pm-container ${containerClassName}`.trim()}>{children}</div>
    </section>
  );
}
