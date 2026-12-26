// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

fn main() {
    #[cfg(target_os = "windows")]
    {
        // asInvoker：双击启动不再弹 UAC（老大 2026-12-22 要求）。
        // 代价：非管理员时 MFT 直读不可用，自动降级递归遍历（约 10s/41万文件）。
        // 需要秒扫时用户可主动右键"以管理员身份运行"，UI 会检测权限并提示。
        // 无论 dev/release 都注入 manifest，仅为携带 Common-Controls v6 依赖
        // （缺它会报 TaskDialogIndirect 入口点找不到）。
        use tauri_build::{Attributes, WindowsAttributes};
        let manifest = r#"
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity version="1.0.0.0" processorArchitecture="*" name="DiskScope.App" type="win32"/>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>
      <supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}"/>
      <supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/>
    </application>
  </compatibility>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0" processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">permonitorv2</dpiAwareness>
    </windowsSettings>
  </application>
</assembly>
"#;
        let windows = WindowsAttributes::new().app_manifest(manifest);
        tauri_build::try_build(Attributes::new().windows_attributes(windows))
            .expect("failed to run tauri build script");
    }
    #[cfg(not(target_os = "windows"))]
    tauri_build::build()
}
