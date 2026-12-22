# Deploying to Azure

This guide covers the ways to run video-2-image on Microsoft Azure, what each
one costs you in effort and risk, and step-by-step instructions for the two
that work best. Commands use the [Azure CLI](https://learn.microsoft.com/cli/azure/)
(`az`); sign in with `az login` first.

## What you're deploying

Two services, the same as in `docker-compose.yml`:

1. **PocketBase** (`pocketbase/Dockerfile`): the database, user accounts and
   file storage. Everything that is kept lives in its data directory,
   `/pb/pb_data`: a SQLite database plus every uploaded video, screenshot, PDF
   and transcript. **It needs a persistent disk.**
2. **The app** (`Dockerfile`): the web UI and REST API on port `3000`. It keeps
   nothing on disk (uploads are processed in `/tmp`, then stored in PocketBase),
   so it needs no volume.

A few properties of the app decide which Azure services fit:

| Property | What it means on Azure |
| --- | --- |
| Guides wait in a **queue** and are processed in the background after the upload returns `202` | The app must stay running between requests. Anything that scales to zero or unloads idle apps stops the queue (it picks up again on the next start) |
| The queue lives in **one app process**, and on startup the app **requeues every guide that is processing** | Run exactly one replica. Deployments that start the new version before stopping the old one can process the same guide twice |
| `ffmpeg`, ImageMagick and whisper.cpp are **CPU- and memory-heavy** | Give the app at least 2 vCPUs and 4 GiB. More if several people upload at once |
| PocketBase uses **SQLite** | SQLite wants a local disk. Network file shares (Azure Files) work for a single writer, but are slower and riskier |
| PocketBase's external file storage and backups speak **S3** | Azure Blob Storage is not S3-compatible, so on Azure the files normally stay on PocketBase's disk (see [Disk or Blob Storage?](#choosing-a-vm-size-and-disk)) |
| `?wait=true` holds the request open until the guide is built | Azure's load balancers cut requests off after about 4 minutes. Upload without `wait` and follow `/events`, poll, or use a webhook for long videos |
| The app sits **behind a proxy** in every option here | Set `TRUST_PROXY=true`, so the request log and sign-in rate limit see the client's IP, and `APP_URL`, for share links and webhooks |

## Choosing an option

| Option | Effort | Good for | Watch out for |
| --- | --- | --- | --- |
| **[A. Virtual Machine + Docker Compose](#option-a-virtual-machine--docker-compose)** (recommended) | Low | Most deployments: a team or a company | You patch the VM's OS yourself |
| **[B. Azure Container Apps](#option-b-azure-container-apps)** | Medium | Teams that already use Container Apps and want managed TLS, revisions and logs | PocketBase's data on Azure Files; 240-second request timeout; set replicas to exactly 1 |
| **[C. App Service (Web App for Containers)](#option-c-app-service)** | Medium | Teams standardised on App Service | Only suitable for the app, not PocketBase; 230-second request timeout; needs **Always On** |
| **AKS (Kubernetes)** | High | Organisations that already run AKS | Overkill for two single-replica services. Use a `StatefulSet` with an Azure Disk (`ReadWriteOnce`) for PocketBase and a `Deployment` with `replicas: 1` and `strategy: Recreate` for the app |

**Recommendation:** start with **Option A**. It runs the same
`docker-compose.yml` you use locally, PocketBase gets a real local disk, and
there are no platform timeouts or scaling rules to work around. Choose
**Option B** if you specifically want a managed container platform, and accept
that PocketBase's data then lives on a network share.

A hybrid also works: the app on Container Apps or App Service, and PocketBase
on a small VM (Option A with only the `pocketbase` service), reachable over a
private virtual network.

## Before you start (all options)

- An Azure subscription, and the Azure CLI signed in (`az login`).
- A resource group and a region, used in every command below:

  ```sh
  export RG=video-2-image
  export LOCATION=westeurope
  az group create --name $RG --location $LOCATION
  ```

- A strong superuser password for PocketBase. The app signs in to PocketBase
  with it:

  ```sh
  export PB_SUPERUSER_EMAIL=video2image@example.com
  export PB_SUPERUSER_PASSWORD="$(openssl rand -base64 32)"
  ```

  Store it somewhere safe (for example Azure Key Vault or your password manager).
- Optionally, a domain such as `video2image.example.com`. Every option below
  also works with the hostname Azure gives you.

---

## Option A: Virtual Machine + Docker Compose

One Linux VM runs PocketBase, the app and [Caddy](https://caddyserver.com) (a
reverse proxy that gets an HTTPS certificate automatically).

### Choosing a VM size and disk

**CPU and memory.** Two vCPUs and 8 GiB suit a small company; as a guide,
about 20 guides a day with one or two processing at once. The README's
measurement is about 3 seconds end to end for a 20-second recording on 2 cores
with the `base.en` model, so 5–10 minute recordings finish in a minute or two.
ImageMagick is capped at 256 MiB / 512 MiB by default and the speech model
needs a few hundred MB, so two guides at once fit comfortably in 8 GiB; with
4 GiB, two large ones at once can run out of memory. Uploads are streamed to disk,
so they need little memory, but they do need free space in the temporary folder.

| Size | vCPUs / RAM | Pick it when |
| --- | --- | --- |
| `Standard_B2ms` | 2 / 8 GiB | Light, occasional use (the cheapest that fits). Burstable: it banks CPU credits while idle and spends them on bursts, which is enough for short jobs spread through the day. Constant back-to-back processing drains the credits and slows it down |
| `Standard_D2s_v5` (or AMD `D2as_v5`) | 2 / 8 GiB | Consistent speed, for example when people upload batches of recordings |
| `Standard_D4s_v5` (or `B4ms`) | 4 / 16 GiB | Guides queue up or feel slow, several people upload at once, or you use a larger speech model |

The AMD sizes work just as well: the image's whisper.cpp build only needs AVX2.
Resizing later is one command and a reboot, and the data stays on the disk:

```sh
az vm resize -g $RG -n video-2-image --size Standard_D4s_v5
```

**Disk space.** Each guide keeps the original video (up to 512 MB), the
screenshots, a PDF and a transcript. At about 20 guides a day, plan for a few
hundred MB to 1 GB a day depending on recording length and screenshot
interval: roughly 10–30 GB a month if nothing is deleted. Start with 128–256 GB,
grow the disk when it's about 70% full, and delete guides you no longer need
(in the UI or with `DELETE /api/guides/:id`). Check usage with `df -h` and
`docker system df`.

**Disk type.** Use a **Standard SSD** (`StandardSSD_LRS`). Premium SSD isn't
needed at this load, and Standard HDD is noticeably slower for SQLite.

**Disk or Blob Storage?** Per gigabyte, Blob Storage is much cheaper, but at
this scale the difference is small, and disk is the better fit:

| Storage | ≈ $/GB/month | Billed for |
| --- | --- | --- |
| Premium SSD managed disk | ~0.13–0.15 | The full provisioned size, used or not |
| Standard SSD managed disk | ~0.07–0.08 | The full provisioned size, plus small transaction fees |
| Standard HDD managed disk | ~0.04–0.05 | The full provisioned size, plus transaction fees |
| Blob, Hot tier | ~0.02 | Only what's stored, plus per-operation fees |
| Blob, Cool / Cold tier | ~0.01 / ~0.004 | Only what's stored; reads cost more, with minimum retention periods |

Prices are approximate US list prices; they vary by region and change, so check
the [Azure pricing calculator](https://azure.microsoft.com/pricing/calculator/).
After a year at 20 guides a day (about 150–350 GB), a 256 GB or 512 GB Standard
SSD costs roughly $19 or $38 a month, against $3–7 for the same data in Blob
Hot. But:

- Disks come in fixed sizes and can grow but not shrink, so start small.
- The VM has a disk anyway, and PocketBase's data costs nothing extra on it
  until you outgrow it.
- Blob Storage has no S3-compatible API, which is what PocketBase's external
  file storage needs. Using it means running a gateway such as
  [S3Proxy](https://github.com/gaul/s3proxy) next to PocketBase: one more
  component to run, secure and debug. S3-compatible storage outside Azure
  (AWS S3, Cloudflare R2, Backblaze B2) works directly, but moves your data out
  of Azure.

Blob Storage starts to pay off at several terabytes, or for archiving. Even
then, the simple route is to download old guides as zips, store them in a Blob
container in the Cool or Cold tier, and delete them from PocketBase, rather
than moving PocketBase's live file storage to Blob.

### 1. Create the VM

```sh
az vm create \
  --resource-group $RG \
  --name video-2-image \
  --image Ubuntu2404 \
  --size Standard_D2s_v5 \
  --os-disk-size-gb 128 \
  --storage-sku StandardSSD_LRS \
  --admin-username azureuser \
  --generate-ssh-keys \
  --public-ip-sku Standard \
  --public-ip-address-dns-name video2image-<something-unique>

az vm open-port --resource-group $RG --name video-2-image --port 80,443 --priority 1010
```

- **Size and disk:** see [Choosing a VM size and disk](#choosing-a-vm-size-and-disk).
  `--size Standard_B2ms` works too for light use.
- **Data location:** the OS disk holds the `pb_data` volume. To resize and
  snapshot the data separately, attach a data disk instead and point Docker's
  data directory at it.
- **Hostname:** `--public-ip-address-dns-name` gives the VM a name like
  `video2image-xyz.westeurope.cloudapp.azure.com`. Use it as-is, or point your
  own domain's DNS `A` record at the VM's public IP
  (`az vm show -d -g $RG -n video-2-image --query publicIps -o tsv`).
- Only ports 22, 80 and 443 are open in the VM's network security group, so
  PocketBase (8090) and the app (3000) are not reachable from outside.

### 2. Install Docker and get the code

```sh
ssh azureuser@video2image-xyz.westeurope.cloudapp.azure.com

curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker

git clone <your repository URL> video-2-image
cd video-2-image
```

### 3. Configure

Create `.env` (see `.env.example` for every variable):

```sh
cat > .env <<'EOF'
PB_SUPERUSER_EMAIL=video2image@example.com
PB_SUPERUSER_PASSWORD=<the password from "Before you start">
APP_URL=https://video2image-xyz.westeurope.cloudapp.azure.com
TRUST_PROXY=true
DOMAIN=video2image-xyz.westeurope.cloudapp.azure.com
EOF
chmod 600 .env
```

Add a Compose override that puts Caddy in front of the app and stops
publishing the app's and PocketBase's ports on the host. Docker Compose loads
`docker-compose.override.yml` automatically:

```yaml
# docker-compose.override.yml
services:
  pocketbase:
    ports: !reset []
  app:
    ports: !reset []
  caddy:
    image: caddy:2
    restart: unless-stopped
    environment:
      DOMAIN: ${DOMAIN:?Set DOMAIN in .env}
    command: caddy reverse-proxy --from ${DOMAIN} --to app:3000
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - caddy_data:/data
    depends_on:
      - app

volumes:
  caddy_data:
```

### 4. Start it

```sh
docker compose up -d --build --wait
```

The first build takes a few minutes (it compiles whisper.cpp and downloads the
142 MB speech model). The `pocketbase` service creates the superuser from
`.env` on startup, and the app creates its collections. Caddy requests a Let's
Encrypt certificate on the first request to your domain.

### 5. Create user accounts and an API key

There's no public signup. Create each person's account on the VM, which prints a
generated password:

```sh
docker compose exec app bun run scripts/user.ts create <user-email>
```

Or use the PocketBase dashboard, through an SSH tunnel (add `ports: ["127.0.0.1:8090:8090"]` under `pocketbase` in the override first,
then `docker compose up -d`):

```sh
ssh -L 8090:127.0.0.1:8090 azureuser@video2image-xyz.westeurope.cloudapp.azure.com
# then open http://localhost:8090/_/ and sign in as the superuser
```

There, add people under **Collections → users → + New record**. They sign in
at `https://<your domain>/` and create API keys under **API keys**. Keys can
also be managed on the VM:

```sh
docker compose exec app bun run scripts/api-key.ts create <user-email> my-laptop
```

Then [check the deployment](#check-the-deployment).

### Updating

```sh
cd video-2-image && git pull && docker compose up -d --build --wait
```

Compose stops the old app container before starting the new one. A guide that
is processing at that moment is marked `failed`; upload it again.

### Backups

Everything is in the `pb_data` Docker volume on the VM's disk.

- **Azure Backup** for the VM (or scheduled snapshots of its disk) gives you
  whole-machine restore points with no changes to the app.
- PocketBase's own backups (**Settings → Backups** in the dashboard) create a
  zip in `pb_data/backups`. Its "upload to S3" option needs an S3-compatible
  service, which Azure Blob Storage is not; to keep copies in Azure, copy the
  zips to a Blob container with `azcopy` or `az storage blob upload` from a
  cron job.

---

## Option B: Azure Container Apps

Both services run as container apps in one Container Apps environment:
PocketBase with internal-only ingress and an Azure Files volume, the app with
public HTTPS ingress.

### Things to know first

- **Exactly one replica each.** Set `--min-replicas 1 --max-replicas 1` on
  both. Scale-to-zero (the default minimum is 0) stops the app while guides are
  still processing in the background, and more than one PocketBase replica
  would corrupt its database.
- **PocketBase's data is on Azure Files**, a network share. SQLite works on it
  with a single writer, but slower than on a local disk, and SQLite's
  maintainers advise against network filesystems. Prefer an **NFS** share
  (Premium file storage, needs an environment in your own virtual network) over
  SMB, keep backups, and if you see `database is locked` errors, move
  PocketBase to a VM (the hybrid set-up under
  [Choosing an option](#choosing-an-option)).
- **Requests time out after 240 seconds** at the Container Apps ingress. Don't
  use `?wait=true` for long recordings; upload without it and follow
  `GET /api/guides/:id/events`, poll `GET /api/guides/:id`, or use a webhook.
- **Updates start the new revision before stopping the old one.** For a short
  time two copies of the app run, and the new one requeues guides the old one
  is still processing, so both may work on them. Deploy when nobody is
  uploading.
- **Resources:** the Consumption profile allows up to 4 vCPUs and 8 GiB per
  replica. Use `--cpu 2 --memory 4Gi` or more for the app.

### 1. Create a registry and push the images

```sh
export ACR=video2image$RANDOM   # must be globally unique, letters and digits only
az acr create --resource-group $RG --name $ACR --sku Basic
az acr login --name $ACR

# Build for amd64 (Container Apps runs linux/amd64; needed on Apple Silicon)
docker buildx build --platform linux/amd64 -t $ACR.azurecr.io/video-2-image:1 --push .
docker buildx build --platform linux/amd64 -t $ACR.azurecr.io/pocketbase:1 --push ./pocketbase
```

You can build in Azure instead with `az acr build`. If you do, pass
`--platform linux/amd64` and, for PocketBase, `--build-arg TARGETARCH=amd64`,
since its `Dockerfile` uses `TARGETARCH` to pick the download.

### 2. Create the environment and the file share

```sh
az containerapp env create --resource-group $RG --name v2i-env --location $LOCATION

export STORAGE=v2istore$RANDOM
az storage account create --resource-group $RG --name $STORAGE \
  --location $LOCATION --sku Standard_LRS --kind StorageV2
az storage share-rm create --resource-group $RG --storage-account $STORAGE \
  --name pbdata --quota 100

az containerapp env storage set --resource-group $RG --name v2i-env \
  --storage-name pbdata \
  --azure-file-account-name $STORAGE \
  --azure-file-account-key "$(az storage account keys list -g $RG -n $STORAGE --query '[0].value' -o tsv)" \
  --azure-file-share-name pbdata \
  --access-mode ReadWrite
```

This creates an SMB share. For NFS, create a Premium `FileStorage` account
with an NFS share, create the environment with `--infrastructure-subnet-resource-id`
in your own virtual network, and register the share with
`--storage-type NfsAzureFile`; see Microsoft's
[Container Apps storage mounts](https://learn.microsoft.com/azure/container-apps/storage-mounts)
documentation.

### 3. Deploy PocketBase

```sh
az containerapp create --resource-group $RG --name pocketbase \
  --environment v2i-env \
  --image $ACR.azurecr.io/pocketbase:1 \
  --registry-server $ACR.azurecr.io --registry-identity system \
  --ingress internal --target-port 8090 \
  --min-replicas 1 --max-replicas 1 \
  --cpu 0.5 --memory 1Gi \
  --secrets pb-email="$PB_SUPERUSER_EMAIL" pb-password="$PB_SUPERUSER_PASSWORD" \
  --env-vars PB_SUPERUSER_EMAIL=secretref:pb-email PB_SUPERUSER_PASSWORD=secretref:pb-password
```

Container Apps can't attach a volume from these flags, so add it to the app's
YAML:

```sh
az containerapp show --resource-group $RG --name pocketbase -o yaml > pocketbase.yaml
```

Edit `pocketbase.yaml`: under `properties.template`, add `volumes`, and add
`volumeMounts` to the container:

```yaml
properties:
  template:
    containers:
      - name: pocketbase
        # ...keep the existing image, env and resources...
        volumeMounts:
          - volumeName: pbdata
            mountPath: /pb/pb_data
    volumes:
      - name: pbdata
        storageName: pbdata
        storageType: AzureFile   # NfsAzureFile for an NFS share
```

```sh
az containerapp update --resource-group $RG --name pocketbase --yaml pocketbase.yaml
```

### 4. Deploy the app

```sh
az containerapp create --resource-group $RG --name video-2-image \
  --environment v2i-env \
  --image $ACR.azurecr.io/video-2-image:1 \
  --registry-server $ACR.azurecr.io --registry-identity system \
  --ingress external --target-port 3000 \
  --min-replicas 1 --max-replicas 1 \
  --cpu 2 --memory 4Gi \
  --secrets pb-email="$PB_SUPERUSER_EMAIL" pb-password="$PB_SUPERUSER_PASSWORD" \
  --env-vars POCKETBASE_URL=http://pocketbase \
             PB_SUPERUSER_EMAIL=secretref:pb-email \
             PB_SUPERUSER_PASSWORD=secretref:pb-password

export FQDN=$(az containerapp show -g $RG -n video-2-image --query properties.configuration.ingress.fqdn -o tsv)
az containerapp update -g $RG -n video-2-image --set-env-vars APP_URL=https://$FQDN TRUST_PROXY=true
echo https://$FQDN
```

- `POCKETBASE_URL=http://pocketbase`: apps in the same environment reach each
  other by name; internal ingress forwards port 80 to PocketBase's `8090`.
- `APP_URL` gives share links and webhooks the right address, and lets the
  sign-in and upload forms pass the CSRF check behind Container Apps' HTTPS
  ingress. If you add a custom domain, set it to that.
- `TRUST_PROXY=true`: the ingress sets `X-Forwarded-For`, so the app logs and
  rate-limits the client's IP rather than the ingress's.
- Container Apps ignores the image's `HEALTHCHECK`. The default probes (TCP on
  port 3000) are enough. If you add an HTTP readiness probe on `/health`, don't
  make it the liveness probe: `/health` also returns `503` while PocketBase is
  unreachable, and restarting the app wouldn't fix that.

**Custom domain:** add a `CNAME` record pointing at `$FQDN` and the `TXT`
record `az containerapp hostname add` asks for, then bind a free managed
certificate:

```sh
az containerapp hostname add  -g $RG -n video-2-image --hostname video2image.example.com
az containerapp hostname bind -g $RG -n video-2-image --hostname video2image.example.com \
  --environment v2i-env --validation-method CNAME
```

### 5. Create user accounts and an API key

Create each person's account from the app's console, which prints a generated
password:

```sh
az containerapp exec -g $RG -n video-2-image --command "bun run scripts/user.ts create <user-email>"
```

PocketBase has internal ingress only, so its dashboard isn't public. If you need
it, switch to external ingress for a moment, then switch it back:

```sh
az containerapp ingress update -g $RG -n pocketbase --type external
az containerapp show -g $RG -n pocketbase --query properties.configuration.ingress.fqdn -o tsv
# open https://<that fqdn>/_/ and sign in as the superuser
az containerapp ingress update -g $RG -n pocketbase --type internal
```

API keys are created by users in the web UI, or from the app's console:

```sh
az containerapp exec -g $RG -n video-2-image --command "bun run scripts/api-key.ts create <user-email> my-laptop"
```

Then [check the deployment](#check-the-deployment).

### Updating

```sh
docker buildx build --platform linux/amd64 -t $ACR.azurecr.io/video-2-image:2 --push .
az containerapp update -g $RG -n video-2-image --image $ACR.azurecr.io/video-2-image:2
```

Use a new tag for each release so Container Apps creates a new revision.
Deploy when nobody is uploading (see [Things to know first](#things-to-know-first)).

### Backups

Turn on **Azure Backup for Azure Files** (share snapshots) for the `pbdata`
share. PocketBase's built-in backups also work, and are written to
`pb_data/backups` on the same share.

### Logs

`az containerapp logs show -g $RG -n video-2-image --follow`, or the Log
Analytics workspace the environment created.

---

## Option C: App Service

App Service's **Web App for Containers** can run the app image. It isn't a good
home for PocketBase: App Service's persistent storage (`/home`) is a network
share, and its multi-container Docker Compose support is being retired. Run
PocketBase on a VM (Option A with only the `pocketbase` service) or on
Container Apps (Option B), and connect the web app to it over a virtual
network.

Settings that matter:

| Setting | Value | Why |
| --- | --- | --- |
| Plan | Linux, **P1v3** or larger (2 vCPUs) | ffmpeg, ImageMagick and whisper.cpp need the CPU |
| **Always On** | On | Otherwise App Service unloads the app when idle and kills guides processing in the background |
| Instance count | 1, autoscale off | The app must run as a single instance |
| `WEBSITES_PORT` | `3000` | The port the container listens on |
| `POCKETBASE_URL`, `PB_SUPERUSER_EMAIL`, `PB_SUPERUSER_PASSWORD` | As in Option B | Store the password as a Key Vault reference or a slot setting |
| `APP_URL` | `https://<app>.azurewebsites.net` or your domain | Share links, webhooks, and the CSRF check behind App Service's HTTPS front end |
| `TRUST_PROXY` | `true` | The front end sets `X-Forwarded-For` (with the client's port, which the app removes) |
| Health check path | `/health` | Optional |

App Service ends requests after **230 seconds**, so don't use `?wait=true` for
long videos. Avoid deployment-slot swaps while guides are processing: the
swapped-in instance requeues them, so they start again from the beginning.

```sh
az appservice plan create -g $RG -n v2i-plan --is-linux --sku P1v3
az webapp create -g $RG -p v2i-plan -n video2image-<unique> \
  --container-image-name $ACR.azurecr.io/video-2-image:1 \
  --assign-identity [system] --acr-use-identity
az webapp config set -g $RG -n video2image-<unique> --always-on true
az webapp config appsettings set -g $RG -n video2image-<unique> --settings \
  WEBSITES_PORT=3000 POCKETBASE_URL=http://<pocketbase private address>:8090 \
  PB_SUPERUSER_EMAIL=... PB_SUPERUSER_PASSWORD=... \
  APP_URL=https://video2image-<unique>.azurewebsites.net TRUST_PROXY=true
```

The web app's managed identity needs the `AcrPull` role on the registry.

---

## Check the deployment

```sh
export V2I_BASE_URL=https://video2image.example.com
export V2I_KEY=v2i_...

# Should print {"ok":true,"missing":[],"pocketbase":true,"transcription":{"available":true,...}}
curl $V2I_BASE_URL/health

# Should print 401: API routes need a key
curl -i $V2I_BASE_URL/api/guides

# Upload a short recording and wait for the result
curl -H "Authorization: Bearer $V2I_KEY" \
  -F video=@recording.mov \
  "$V2I_BASE_URL/api/guides?wait=true"
```

See [getting-started.md](getting-started.md) for the full API walkthrough.

## Troubleshooting

| Problem | Likely cause and fix |
| --- | --- |
| App exits with `Set PB_SUPERUSER_EMAIL and PB_SUPERUSER_PASSWORD` | The variables are missing on the app |
| App exits with `Could not sign in to PocketBase ... 400` | Wrong superuser email or password. The PocketBase image creates the superuser from its own `PB_SUPERUSER_*` variables, so both services need the same values |
| App exits with `Could not sign in to PocketBase ... 0` | `POCKETBASE_URL` is wrong or unreachable. On Container Apps check PocketBase's ingress is enabled (internal) and use `http://pocketbase`; on App Service check the virtual network integration |
| Sign-in or upload forms return `403` | Set `APP_URL` to the exact public URL, including `https://` and no trailing slash |
| Guides fail with `Server restarted before the guide finished` | The app was stopped mid-guide: scale-to-zero (Container Apps minimum replicas 0), App Service without **Always On**, or a deployment. Set the minimum to 1 and deploy when idle |
| Long uploads with `?wait=true` return `504` or the connection drops after about 4 minutes | The platform's request timeout. Upload without `wait` and poll `GET /api/guides/:id` |
| Upload returns `413` | The file is over the app's 512 MB upload limit. Compress the recording first |
| Guide fails with `ran out of memory … (exit code 137)` | Give the app more memory, or lower `MAGICK_MEMORY_LIMIT` / `MAGICK_MAP_LIMIT` |
| PocketBase logs `database is locked` or is slow (Container Apps) | SQLite on an SMB share. Switch to an NFS share or move PocketBase to a VM |
| Image fails to start with `exec format error` | It was built for arm64 (Apple Silicon). Rebuild with `--platform linux/amd64` |
| `/health` returns `503` with tools listed in `missing` | The image wasn't built from this repository's `Dockerfile` |
