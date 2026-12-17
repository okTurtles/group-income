# Deploying Group Income with Docker

The official Docker image, [`okturtles/groupincome`](https://hub.docker.com/r/okturtles/groupincome), runs a Group Income server. It holds a Group Income release and `chel`, the [Chelonia server](https://github.com/okTurtles/chel). `chel` serves the app on port 8000. The image is available for `linux/amd64` and `linux/arm64`.

Each Group Income release has a tag with its version, for example `okturtles/groupincome:2.9.3`. The `latest` tag is the newest release.

All of the server's data is in one volume, mounted at `/home/unpriv/gi/data`. It holds `chel.toml` (the settings) and the database. The commands below use a named volume, `gi-data`.

## Getting Started

You need:

- A Linux server with [Docker Engine](https://docs.docker.com/engine/install/) 28.3.3 or newer. Older versions let other hosts on the local network connect to ports that are published only to `127.0.0.1`. To see the version, run `docker version --format '{{.Server.Version}}'`.
- A domain name for the server, for example `gi.example.com`.
- A reverse proxy with a TLS certificate (HTTPS) in front of the container. The example below uses nginx.

### 1. Make `chel.toml`

`chel init` writes a new `chel.toml`, with a new `server_id`, in its working directory. So run it in `data/`:

```sh
docker run --rm -v gi-data:/home/unpriv/gi/data -w /home/unpriv/gi/data okturtles/groupincome chel init
```

Docker makes the `gi-data` volume the first time a command uses it.

### 2. Edit `chel.toml`

```sh
docker run --rm -it -v gi-data:/home/unpriv/gi/data okturtles/groupincome nano data/chel.toml
```

- Under `[database]`, set `backend = "sqlite"`. The default, `"mem"`, loses all data when the server stops. The database is then `data/chelonia.db`.
- Under `[server.vapid]`, remove the `#` before `email` and set your contact address. The server gives this address to the push services of the browsers.
- Keep `host = "0.0.0.0"` and `port = 8000`.
- Paths in `chel.toml` are relative to `/home/unpriv/gi`, and the server can write only to `data/`. So paths must start with `data/`.
- Never change `server_id` after the server has data. The comment above it in the file tells why.
- The comments in the file explain the other settings, for example the sign-up limits per IP address under `[server.signup.limit]`.

In `nano`, press Ctrl+O to save and Ctrl+X to exit.

### 3. Start the server

```sh
docker run -d --name groupincome --restart unless-stopped \
  -v gi-data:/home/unpriv/gi/data -p 127.0.0.1:8000:8000 okturtles/groupincome
```

- `-p 127.0.0.1:8000:8000` makes port 8000 available only on the server itself, for the reverse proxy.
- `--restart unless-stopped` starts the container again after a crash or a reboot.

Check that it started:

```sh
docker logs groupincome
```

The log must show `Backend server running at: http://0.0.0.0:8000`.

To change a setting later, edit the file in the running container, then restart it:

```sh
docker exec -it groupincome nano data/chel.toml
docker restart groupincome
```

### 4. Set up the reverse proxy

The image runs with `NODE_ENV=production`, which turns on the sign-up limits per client IP address. The server reads the client's IP address from the `X-Real-IP` header and does not check it. So:

- The reverse proxy must set `X-Real-IP` to the client's address.
- Never publish port 8000 to the internet. A client that connects to it directly can send any `X-Real-IP` value.
- The reverse proxy must pass the WebSocket headers `Upgrade` and `Connection`.
- The server accepts file uploads (for example chat attachments) of up to 30 MB. nginx accepts only 1 MB by default.

An example nginx config, for example in `/etc/nginx/conf.d/groupincome.conf`:

```nginx
map $http_upgrade $connection_upgrade {
  default upgrade;
  '' close;
}

server {
  listen 443 ssl;
  server_name gi.example.com;
  ssl_certificate /etc/letsencrypt/live/gi.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/gi.example.com/privkey.pem;

  # The upload limit of the server (fileUploadMaxBytes in chel.toml)
  client_max_body_size 30m;

  location / {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
  }
}
```

### Options

- To keep the data in a host directory instead of a named volume, use `-v /srv/groupincome:/home/unpriv/gi/data` in each command. The server runs as the user `unpriv` (UID 1000), so the directory must belong to UID 1000. Before the first command, make the directory with that owner: `sudo install -d -o 1000 -g 1000 /srv/groupincome`. If the directory does not exist, Docker makes it with the owner `root`, and `chel init` cannot write to it.
- To send mail from the container with `mail`, mount an [msmtp](https://marlam.de/msmtp/) config at `/etc/msmtprc`, for example with `-v /etc/msmtprc:/etc/msmtprc:ro`.

## Updating Group Income

1. Get the new image:

    ```sh
    docker pull okturtles/groupincome
    ```

2. Stop the server and back up the data. This copies the volume to a directory named for today's date:

    ```sh
    docker stop groupincome
    docker cp groupincome:/home/unpriv/gi/data gi-data-backup-$(date +%F)
    ```

3. Remove the old container, then start a new one with the same `docker run` command as in [Start the server](#3-start-the-server). The data stays in the volume.

    ```sh
    docker rm groupincome
    docker run -d --name groupincome --restart unless-stopped \
      -v gi-data:/home/unpriv/gi/data -p 127.0.0.1:8000:8000 okturtles/groupincome
    ```

4. Check the log:

    ```sh
    docker logs groupincome
    ```

To choose when updates happen, use a version tag instead of `latest` in every command, for example `okturtles/groupincome:2.9.3`. To update, change the tag.
