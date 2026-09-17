import { Platform, TextStyle } from 'react-native';

const monoFont = Platform.select({
  ios: 'Menlo',
  default: 'monospace',
});

export const typography = {
  monoFamily: monoFont,
  
  largeTitle: {
    fontSize: 32,
    fontWeight: '700',
    letterSpacing: 0.35,
    color: '#FAFAFA',
  } as TextStyle,

  title1: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: 0.3,
    color: '#FAFAFA',
  } as TextStyle,

  title2: {
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: 0.2,
    color: '#FAFAFA',
  } as TextStyle,

  headline: {
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.4,
    color: '#FAFAFA',
  } as TextStyle,

  body: {
    fontSize: 16,
    fontWeight: '400',
    lineHeight: 22,
    color: '#FAFAFA',
  } as TextStyle,

  callout: {
    fontSize: 15,
    fontWeight: '500',
    color: '#A1A1AA',
  } as TextStyle,

  subheadline: {
    fontSize: 14,
    fontWeight: '400',
    color: '#A1A1AA',
  } as TextStyle,

  footnote: {
    fontSize: 12,
    fontWeight: '400',
    color: '#71717A',
  } as TextStyle,

  plateHero: {
    fontFamily: monoFont,
    fontSize: 36,
    fontWeight: '800',
    letterSpacing: 3,
    color: '#10B981',
  } as TextStyle,

  monoMetric: {
    fontFamily: monoFont,
    fontSize: 16,
    fontWeight: '600',
    color: '#FAFAFA',
  } as TextStyle,
};
