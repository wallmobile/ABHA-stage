import { Platform, useWindowDimensions } from 'react-native';

/** Desktop browsers get the sidebar layout; phones, tablets in portrait and native apps keep the stacked one. */
export function useWideWeb(): boolean {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= 1024;
}
