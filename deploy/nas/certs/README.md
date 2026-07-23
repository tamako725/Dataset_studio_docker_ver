# TLS 证书目录

Docker 镜像构建前，在本目录放置部署环境自己的证书：

```text
server-chain.pem  服务器证书及证书链
server-key.pem    与证书匹配的私钥
```

`Dockerfile.web` 会把这两个文件复制到 Nginx 镜像。真实证书和私钥已被仓库忽略，不要提交。

如果使用内部 CA，还需要把公开 CA 证书安全分发到采集设备并完成信任配置；私钥只能保存在部署主机。
