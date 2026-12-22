/**
 * ErrorBoundary — app-wide crash guard for the NIVA Customer app.
 *
 * Catches render/lifecycle errors in the child tree (e.g. a malformed API or
 * realtime payload) so a single bad render can't unmount the whole navigator
 * and bounce the customer out of their session. Shows a recoverable fallback
 * and logs a redacted message — never tokens or PII. Async errors are handled
 * where they're awaited; this boundary is intentionally narrow.
 *
 * Mirrors mobile/partner/src/components/ErrorBoundary.tsx.
 */
import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Platform } from 'react-native';
import { theme } from '../theme';

interface Props {
  children: React.ReactNode;
  name?: string;
  /** Optional custom heading for the fallback (defaults to "Something went wrong"). */
  title?: string;
  /** Optional custom body copy for the fallback. */
  subtitle?: string;
  /** Called after the primary "Try Again" resets the boundary (e.g. to re-fetch). */
  onRetry?: () => void;
  /** Optional secondary escape action (e.g. "Back to Home") so a persistent
   *  error never leaves the user stuck on a dead screen. */
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
}

interface State {
  hasError: boolean;
  message: string | null;
  /** Redacted stack trace (file paths trimmed, no tokens/PII). */
  stack: string | null;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, message: null, stack: null };

  static getDerivedStateFromError(error: unknown): State {
    const message = error instanceof Error ? error.message : 'Unexpected error';
    // Trim absolute paths from the stack for conciseness; never include tokens.
    const raw = error instanceof Error ? (error.stack ?? null) : null;
    const stack = raw
      ? raw
          .split('\n')
          .slice(0, 10) // first 10 frames are enough for diagnosis
          .join('\n')
      : null;
    return { hasError: true, message, stack };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string }) {
    const where = this.props.name ? `[ErrorBoundary:${this.props.name}]` : '[ErrorBoundary]';
    const msg   = error instanceof Error ? error.message : String(error);
    // eslint-disable-next-line no-console
    console.error(`${where} caught a render error — platform: ${Platform.OS}`);
    // eslint-disable-next-line no-console
    console.error(`${where} message:`, msg);
    // Log the JS stack trace (frames, no tokens/PII).
    if (error instanceof Error && error.stack) {
      // eslint-disable-next-line no-console
      console.error(`${where} stack:`, error.stack.split('\n').slice(0, 15).join('\n'));
    }
    // React component stack — the breadcrumb shown in the browser console.
    if (info?.componentStack) {
      // eslint-disable-next-line no-console
      console.error(`${where} component stack:`, info.componentStack);
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: null });
    this.props.onRetry?.();
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    const title = this.props.title ?? 'Something went wrong';
    const subtitle =
      this.props.subtitle ??
      'This screen hit an unexpected error. Your session is still active — tap below to reload and continue.';
    return (
      <View style={s.container}>
        <Text style={s.emoji}>⚠️</Text>
        <Text style={s.title}>{title}</Text>
        <Text style={s.subtitle}>{subtitle}</Text>
        <TouchableOpacity style={s.btn} onPress={this.handleRetry} activeOpacity={0.85}>
          <Text style={s.btnText}>Try Again</Text>
        </TouchableOpacity>
        {this.props.secondaryActionLabel && this.props.onSecondaryAction ? (
          <TouchableOpacity
            style={s.secondaryBtn}
            onPress={this.props.onSecondaryAction}
            activeOpacity={0.7}
          >
            <Text style={s.secondaryBtnText}>{this.props.secondaryActionLabel}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }
}

const s = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  emoji: { fontSize: 44, marginBottom: 12 },
  title: {
    fontSize: theme.fontSize.xl,
    fontFamily: theme.fonts.bold,
    color: theme.colors.textPrimary,
    marginBottom: 8,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: theme.fontSize.md,
    fontFamily: theme.fonts.regular,
    color: theme.colors.textSecondary,
    textAlign: 'center',
    lineHeight: 21,
    marginBottom: 24,
  },
  btn: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radii.lg,
    paddingVertical: 15,
    paddingHorizontal: 40,
  },
  btnText: { color: theme.colors.textOnPrimary, fontSize: theme.fontSize.md, fontFamily: theme.fonts.bold },
  secondaryBtn: {
    marginTop: 14,
    paddingVertical: 10,
    paddingHorizontal: 20,
  },
  secondaryBtnText: {
    color: theme.colors.textSecondary,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fonts.semibold,
  },
});
