"""
build.py - DeepSeek Windows 构建脚本

功能概述：
    自动构建 Windows 版本的 Electron 产物，并根据当前系统是否为 WSL
    将产物复制到对应位置：
    - WSL 环境：复制到 Windows 用户桌面文件夹
    - 非 WSL 环境：在项目根目录下新建 output 文件夹并复制产物

    服务对象：DeepSeek 桌面客户端的 Windows 版本发布流程。
"""

import os
import sys
import shutil
import subprocess
import platform


def is_wsl():
    """检测当前是否运行在 WSL (Windows Subsystem for Linux) 环境中"""
    try:
        with open("/proc/version", "r") as f:
            version_info = f.read().lower()
        return "microsoft" in version_info or "wsl" in version_info
    except FileNotFoundError:
        return False


def get_windows_desktop_path():
    """获取 WSL 中 Windows 用户的桌面路径"""
    # 方法1: 通过 cmd.exe 获取 USERPROFILE
    try:
        result = subprocess.run(
            ["cmd.exe", "/c", "echo", "%USERPROFILE%\\Desktop"],
            capture_output=True, text=True, check=True
        )
        win_path = result.stdout.strip()
        if len(win_path) >= 2 and win_path[1] == ":":
            drive = win_path[0].lower()
            unix_path = win_path[2:].replace("\\", "/")
            wsl_path = f"/mnt/{drive}{unix_path}"
            if os.path.isdir(wsl_path):
                return wsl_path
    except (subprocess.CalledProcessError, FileNotFoundError):
        pass

    # 方法2: 直接使用已知的桌面路径
    known_path = "/mnt/c/Users/ASUS/Desktop"
    if os.path.isdir(known_path):
        return known_path

    # 方法3: 通过 WSL 用户名推断
    user = os.environ.get("USER") or os.environ.get("USERNAME")
    if user:
        candidate = f"/mnt/c/Users/{user}/Desktop"
        if os.path.isdir(candidate):
            return candidate

    return None


def find_node_bin_dir():
    """查找 Node.js 二进制目录"""
    node_path = shutil.which("node")
    if node_path:
        return os.path.dirname(node_path)
    candidates = [
        os.path.expanduser("~/.local/node-linux/bin"),
        "/usr/local/bin",
        "/usr/bin",
    ]
    for d in candidates:
        if os.path.isfile(os.path.join(d, "node")):
            return d
    return None


def build_windows():
    """执行 Windows 版本构建"""
    bin_dir = find_node_bin_dir()
    if not bin_dir:
        print("[build] 错误：未找到 node，请确认 Node.js 已安装")
        sys.exit(1)
    print(f"[build] Node.js 目录: {bin_dir}")
    env = os.environ.copy()
    env["PATH"] = bin_dir + os.pathsep + env.get("PATH", "")
    print("[build] 开始构建 Windows 版本...")
    result = subprocess.run(
        ["npm", "run", "build:win"],
        cwd=os.path.dirname(os.path.abspath(__file__)),
        env=env,
    )
    if result.returncode != 0:
        print("[build] 构建失败！")
        sys.exit(1)
    print("[build] 构建完成。")


def copy_artifacts(destination):
    """将 dist/ 目录下的产物复制到目标路径"""
    project_root = os.path.dirname(os.path.abspath(__file__))
    dist_path = os.path.join(project_root, "dist")

    if not os.path.exists(dist_path):
        print(f"[build] 错误：未找到构建产物目录 {dist_path}")
        sys.exit(1)

    dest_path = os.path.join(destination, "DeepSeek")

    if os.path.exists(dest_path):
        print(f"[build] 目标已存在，正在删除旧版本: {dest_path}")
        shutil.rmtree(dest_path)

    print(f"[build] 正在复制产物到: {dest_path}")
    shutil.copytree(dist_path, dest_path)
    print(f"[build] 复制完成: {dest_path}")


def main():
    # 1. 构建 Windows 版本
    build_windows()

    project_root = os.path.dirname(os.path.abspath(__file__))

    # 2. 检测是否为 WSL 环境
    if is_wsl():
        print("[build] 检测到 WSL 环境")
        desktop = get_windows_desktop_path()
        if desktop and os.path.isdir(desktop):
            copy_artifacts(desktop)
        else:
            print(f"[build] 无法获取 Windows 桌面路径，回退到 output 文件夹")
            output_path = os.path.join(project_root, "output")
            os.makedirs(output_path, exist_ok=True)
            copy_artifacts(output_path)
    else:
        print("[build] 非 WSL 环境")
        output_path = os.path.join(project_root, "output")
        os.makedirs(output_path, exist_ok=True)
        copy_artifacts(output_path)

    print("[build] 全部完成！")


if __name__ == "__main__":
    main()
