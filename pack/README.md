# Daily Bill Android APK 打包说明

本目录用于将 `frontend` 前端静态资源本地打包为 Android APK（通过 Capacitor 内嵌前端资源，无需每次打开重新加载网页文件），并直接请求后端 API。

## 默认配置

- 后端接口地址：`https://daily-bill-backend.luisa.top:16814/api`
- Android SDK 路径：`D:\Job Tools\Android Studio\Sdk`
- 导出文件保存位置：安卓系统 `Download` 文件夹（通过原生 `ExportFilePlugin` 写入 `Environment.DIRECTORY_DOWNLOADS`）

## 使用方式

### 1. 一键打包正式版（已签名，可直接安装）

直接双击：

- `pack\build-apk.bat`

运行后会提示输入版本号（如 `1.0.7`）；直接回车则自动把当前版本最后一位小版本号 `+1`（例如 `1.0.6` -> `1.0.7`），并自动同步递增 `versionCode` 以便直接覆盖升级安装。

或在 PowerShell 中运行：

```powershell
.\pack\build-apk.ps1
```

### 2. 打包调试版

双击 `pack\build-apk-debug.bat`，或运行：

```powershell
.\pack\build-apk.ps1 -BuildType debug
```

### 3. 自定义参数

```powershell
.\pack\build-apk.ps1 -ApiBaseUrl "https://daily-bill-backend.luisa.top:16814/api" -BuildType release -VersionName "1.0.7" -AndroidSdkDir "D:\Job Tools\Android Studio\Sdk"
```

可选参数：

- `-ApiBaseUrl`：后端接口地址
- `-BuildType`：`release`（默认）或 `debug`
- `-VersionName`：指定版本号；未传入且未加 `-NonInteractive` 时会交互提示输入，直接回车自动递增最后一位
- `-VersionCode`：指定 Android `versionCode`（默认在当前值基础上 `+1`）
- `-NonInteractive`：跳过输入提示，直接按最后一位自动 `+1`
- `-AndroidSdkDir`：Android SDK 目录
- `-JavaHome`：指定 JDK 17/21 路径（默认自动使用 `JAVA_HOME` 或 `D:\Job Tools\jdk-21.0.10`）
- `-Clean`：打包前执行一次 Gradle `clean`

## 输出文件

- Android 原生工程：`pack\android\`（`frontend\capacitor.config.ts` 通过 `android.path` 指向此目录）
- 正式版 APK：`pack\output\daily-bill-v<版本号>-release.apk`
- 调试版 APK：`pack\output\daily-bill-v<版本号>-debug.apk`
- 首次打包正式版时会在 `pack\keystore\` 自动生成签名密钥，后续重新打包会复用同一密钥以便直接覆盖升级安装。
