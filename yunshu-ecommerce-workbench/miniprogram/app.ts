import { getAuth, configurationError } from './lib/runtime';

App({
  onLaunch() { if (!configurationError()) void getAuth().restore(); },
  onShow() { if (!configurationError() && getAuth().snapshot().initialized) void getAuth().restore(); },
});
