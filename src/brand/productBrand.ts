// 青逝痕 Tenkinoko 制作
export interface ReportBrand {
  name: string;
  title: string;
  footer: string;
  exportPrefix: string;
  mobileAlbum: string;
  mobileHeaderTitle: string;
  diagnosticsTitle: string;
}

export interface MirrorChyanPlazaBrand {
  url: string;
  websiteUrl: string;
  source: string;
}

export interface ProductBrand {
  mirrorchyanPlaza?: MirrorChyanPlazaBrand;
  id: 'stronghold' | 'telemetry';
  mode: 'full' | 'telemetry';
  name: string;
  shortName: string;
  codename: string;
  windowTitle: string;
  faviconFile: string;
  defaultAlwaysOnTop: boolean;
  reportBrand: ReportBrand;
}

declare const __PRODUCT_BRAND__: ProductBrand | undefined;

export const STRONGHOLD_REPORT_BRAND: ReportBrand = {
  name: 'PRTS 卫戍终端',
  title: 'PRTS 卫戍终端 · 局内战报',
  footer: 'PRTS 卫戍终端 · Stronghold Protocol',
  exportPrefix: 'PRTS战报',
  mobileAlbum: 'PRTS',
  mobileHeaderTitle: 'PRTS 卫戍终端',
  diagnosticsTitle: 'PRTS 卫戍终端 · 战报诊断',
};

export const TELEMETRY_REPORT_BRAND: ReportBrand = {
  name: 'PRTS 卫戍终端[Lite]',
  title: 'PRTS 卫戍终端[Lite] · 局内战报',
  footer: 'PRTS 卫戍终端[Lite] · Stronghold Protocol',
  exportPrefix: 'PRTS战报Lite',
  mobileAlbum: 'PRTS-Lite',
  mobileHeaderTitle: 'PRTS 卫戍终端[Lite]',
  diagnosticsTitle: 'PRTS 卫戍终端[Lite] · 战报诊断',
};

const DEFAULT_PRODUCT_BRAND: ProductBrand = {
  id: 'stronghold',
  mode: 'full',
  name: 'PRTS 卫戍终端',
  shortName: 'PRTS',
  codename: 'PRTS Stronghold',
  windowTitle: 'PRTS 卫戍终端',
  faviconFile: 'app-icon.svg',
  defaultAlwaysOnTop: false,
  reportBrand: STRONGHOLD_REPORT_BRAND,
};

export const PRODUCT_BRAND: ProductBrand =
  typeof __PRODUCT_BRAND__ !== 'undefined' ? __PRODUCT_BRAND__ : DEFAULT_PRODUCT_BRAND;

export const REPORT_BRAND: ReportBrand = PRODUCT_BRAND.reportBrand;
