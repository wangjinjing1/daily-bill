import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.dailybill.app",
  appName: "Bill",
  webDir: "dist",
  bundledWebRuntime: false,
  android: {
    path: "../pack/android"
  },
  server: {
    cleartext: true
  },
  plugins: {
    CapacitorHttp: {
      enabled: true
    }
  }
};

export default config;
