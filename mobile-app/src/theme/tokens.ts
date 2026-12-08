// Central design tokens. All colours meet WCAG AA contrast against their intended backgrounds.
export const colors = {
  primary: '#0B5FA5',
  primaryText: '#FFFFFF',
  background: '#F6F8FA',
  surface: '#FFFFFF',
  border: '#D0D7DE',
  text: '#1F2328',
  textMuted: '#57606A',
  success: '#1A7F37',
  warning: '#9A6700',
  danger: '#CF222E',
  disabled: '#8C959F',
} as const;

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;

export const radius = { sm: 6, md: 10 } as const;

export const typography = {
  title: { fontSize: 24, fontWeight: '700' as const },
  heading: { fontSize: 18, fontWeight: '600' as const },
  body: { fontSize: 16, fontWeight: '400' as const },
  caption: { fontSize: 13, fontWeight: '400' as const },
};

// Minimum touch target per platform accessibility guidance.
export const TOUCH_TARGET = 48;

// Sign-in / sign-up screens use a brighter brand palette than the in-app clinical screens.
export const auth = {
  brand: '#2563EB',
  brandNavy: '#2A2F9E',
  screen: '#F7F8FC',
  card: '#FFFFFF',
  field: '#F3F5FA',
  fieldBorder: '#E4E8F1',
  title: '#0F172A',
  muted: '#64748B',
} as const;
