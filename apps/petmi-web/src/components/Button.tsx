import type { AnchorHTMLAttributes, ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'ghost-light' | 'on-hub';

type ButtonProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  variant?: ButtonVariant;
  children: ReactNode;
  external?: boolean;
};

export function Button({
  href,
  variant = 'primary',
  children,
  className = '',
  external = false,
  ...rest
}: ButtonProps) {
  const externalProps = external
    ? { target: '_blank' as const, rel: 'noopener noreferrer' }
    : {};

  return (
    <a
      href={href}
      className={`pm-btn pm-btn--${variant} ${className}`.trim()}
      {...externalProps}
      {...rest}
    >
      {children}
    </a>
  );
}
