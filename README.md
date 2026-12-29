# 飞行棋（Aeroplane Chess）

## 环境准备

先在电脑上安装 [Node.js](https://nodejs.org/)（建议 20 或 22 LTS 版本，自带 `npm`）。

## 安装步骤

1. 下载代码到自己电脑：

   ```bash
   git clone https://github.com/LiangJiayi666/aeroplane.git
   cd aeroplane
   ```

   （如果没有安装 Git，也可以直接在 GitHub 页面点击 **Code → Download ZIP** 下载并解压，然后用终端进入解压后的文件夹。）

2. 安装依赖：

   ```bash
   npm install
   ```

3. 构建项目：

   ```bash
   npm run build
   ```

## 启动并打开网页游玩

1. 启动服务：

   ```bash
   npm start
   ```

   看到终端提示监听 `http://127.0.0.1:3000` 即表示启动成功。

2. 打开浏览器，访问：

   ```
   http://127.0.0.1:3000
   ```

   即可开始游玩。关闭游戏时，在终端按 `Ctrl + C` 停止服务。

### 常见小提示

- **修改端口**（默认 `3000` 被占用时）：
  - macOS / Linux：`PORT=8080 npm start`
  - Windows PowerShell：`$env:PORT=8080; npm start`
  - 启动后在浏览器访问 `http://127.0.0.1:8080`
- **局域网多人联机**（让同一 Wi-Fi 下的其他电脑/手机打开网页一起玩）：
  - macOS / Linux：`HOST=0.0.0.0 npm start`
  - Windows PowerShell：`$env:HOST="0.0.0.0"; npm start`
  - 其他设备在浏览器访问 `http://<你的本机局域网IP>:3000`
