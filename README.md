# VORTEX — File Upload Service

**Now an Android app.** Files and accounts are stored on the phone itself; nothing is uploaded anywhere.
Jenkins tests and builds the app on every push and publishes it on this repository's
[Releases](https://github.com/vivek1234-byte/FileUpload_Service/releases) page.

```
mobile/          the Android app (Capacitor): www/ screens + logic, tests/, android/ project, Dockerfile
Jenkinsfile      CI/CD: checkout -> test -> build APK -> release on GitHub
frontend/, backend/, k8s/, Dockerfile   the earlier website version (Kubernetes + emptyDir/PVC/MinIO), kept for reference
```

## The Android app

Same features as the website: separate password-protected accounts, add files, list, save a copy,
delete (with confirm popups), delete account, and a 5 GB limit per account (200 MB per file).

| | |
|---|---|
| Where files live | Inside the app, on the phone (the WebView's private file system). Uninstalling the app deletes them. |
| "Save to phone" | Copies a file to `Documents/VORTEX`, where the Files app and other apps can open it |
| Accounts | Local to the phone; passwords stored as PBKDF2-SHA256 hashes |
| Works on | Android 7 and newer. Installing needs no Play Store or fees. |

**Updates:** when the app opens it checks this repository's Releases (read-only; nothing about the user or
their files is sent). A newer build is **downloaded by the app itself** and checked before anything happens:
GitHub's SHA-256 checksum must match, and the file must be VORTEX, a newer version, and signed with the same
key (`UpdaterPlugin.java`). Then **Install** hands it to Android's installer; files and accounts stay. The first
time, Android asks to allow VORTEX to install apps and to confirm the update; after VORTEX has installed itself
once, Android 12+ can update it without a confirmation tap.

**Play Protect safety:** every build runs `mobile/scripts/check-apk.sh`, which fails the build if the app asks for
any permission outside a short allowed list (internet, installing its own updates, plus storage on Android 10 and older), is debuggable, allows
cloud backup of users' files, targets an old Android version, or is not release-signed.

**Install:** on the phone open the latest [release](https://github.com/vivek1234-byte/FileUpload_Service/releases/latest),
tap `vortex.apk`, then *Open → Install* (allow installing from the browser when Android asks).
Installing a newer release over the old one keeps your files.

### Pipeline

```
git push ──► GitHub ──(poll every minute)──► Jenkins
                                               │ Checkout
                                               │ Test        docker build --target test mobile   (23 tests)
                                               │ Build APK   docker build --target apk ...       (signed .apk)
                                               ▼ Release     GitHub Releases: app-v1.0.<build>/vortex.apk
```

Everything runs in Docker (`mobile/Dockerfile`: Node 24 + JDK 21 + Android SDK 36), so Jenkins needs only Docker.
Jenkins credentials (IDs must match the Jenkinsfile):

| ID | Kind | Value |
|---|---|---|
| `vortex-keystore` | Secret file | the signing key `vortex-release.jks` |
| `vortex-keystore-password` | Secret text | its password |
| `github-token` | Secret text | a GitHub token that may create releases in this repository |

Create the signing key once, keep a backup, and never change it: Android only installs an update
if it is signed with the same key as the installed app.

```bash
docker run --rm -it -u "$(id -u):$(id -g)" -v "$PWD":/k:z -w /k eclipse-temurin:21.0.12.1_1-jdk-noble \
  keytool -genkeypair -keystore vortex-release.jks -alias vortex -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=VORTEX"
```

Build locally without Jenkins:

```bash
cd mobile
docker build --target test .
KEYSTORE_PASSWORD='…' docker build --target apk --output out --build-arg VERSION_CODE=1 \
  --secret id=keystore,src=/path/to/vortex-release.jks --secret id=keystore_password,env=KEYSTORE_PASSWORD .
```

Try the screens in a desktop browser: `python3 -m http.server 8001 --directory mobile/www`, then open
http://127.0.0.1:8001 (Chrome/Edge/Firefox support the same storage API). Logic tests: `cd mobile && npm test`.

---

# The earlier website version

Everything below describes the website that ran on Kubernetes before the app replaced it.
The code is still here and works; the Jenkinsfile no longer deploys it.

## The flow

```
git push ──► GitHub ──webhook──► Jenkins
                                   │ Checkout
                                   │ Test          docker build --target test
                                   │ Build image   docker build
                                   │ Push image    docker push  ──► Docker Hub
                                   │ Deploy        kubectl apply ──► Kubernetes ◄── pulls image
                                   ▼ Verify        rollout status + /health
                         Browser ──► Service :30080 ──► Pod ──► emptyDir | PVC | MinIO
```

## Run it locally

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
DATA_DIR=./data .venv/bin/gunicorn --bind 0.0.0.0:8000 --threads 8 wsgi:app
```

Open http://localhost:8000 (port 8080 is taken by Jenkins on this machine). The page needs the backend:
it is served by it and talks to its API.

## Run the tests

```bash
cd backend && .venv/bin/python -m pytest
```

## Docker

```bash
docker build -t vortex-file-upload .

# Like emptyDir: files and accounts are lost when the container is removed
docker run --rm -p 8080:8080 -e SECRET_KEY=change-me -e STORAGE_VOLUME=emptyDir vortex-file-upload

# Like a PVC: a named volume keeps them
docker run --rm -p 8080:8080 -e SECRET_KEY=change-me -e STORAGE_VOLUME=pvc -v vortex-data:/data vortex-file-upload
```

The container runs as a non-root user (uid 10001) and stores everything under `/data`.

## Kubernetes

Three ways to store the files. They all use the same Deployment name (`vortex`), so applying
another mode replaces the app in place.

| Folder | Storage | Delete the pod and… |
|---|---|---|
| `k8s/emptydir/` | `emptyDir`, created and deleted with the pod | files **and accounts are lost** |
| `k8s/pvc/` | `PersistentVolumeClaim` (1Gi) | everything stays |
| `k8s/minio/` | MinIO pod with its own PVC; the app keeps nothing locally | everything stays |

By hand on minikube (no Jenkins):

```bash
docker build -t vortex-file-upload:latest .
minikube image load vortex-file-upload:latest   # copy the image into the cluster
kubectl apply -f k8s/namespace.yaml
cp k8s/secret.example.yaml k8s/secret.yaml   # then edit the values
kubectl apply -f k8s/secret.yaml
kubectl apply -f k8s/service.yaml
kubectl apply -f k8s/pvc/                # or k8s/emptydir/ or k8s/minio/
minikube service vortex -n vortex --url  # the address to open
```

The experiment from the slide:

```bash
kubectl -n vortex delete pod -l app=vortex   # the page shows "The server restarted"
kubectl -n vortex get pods                   # a new pod with a new name
```

On `emptydir` you are signed out ("Account not found on this server"); on `pvc` and `minio` your files are still there.
MinIO's web console: `kubectl -n vortex port-forward svc/minio 9001`, then http://localhost:9001.

Switching mode leaves the old mode's things running (for example the MinIO pod or a PVC).
Remove them with `kubectl delete -f k8s/minio/1-minio.yaml` or `kubectl -n vortex delete pvc vortex-data`.
Start over completely with `kubectl delete namespace vortex`.

## Jenkins

The [Jenkinsfile](Jenkinsfile) has six stages: **Checkout → Test → Build image → Push image → Deploy → Verify**.

1. The Jenkins machine needs Docker and kubectl, and the plugins *Pipeline*, *Git*,
   *GitHub* and *Credentials Binding* (all in Jenkins' suggested plugins).
2. In the Jenkinsfile, `IMAGE` is the Docker Hub repository (`vivekprasad7/vortex-file-upload`).
3. Add the credentials (Manage Jenkins → Credentials), with exactly these IDs:

   | ID | Kind | Value |
   |---|---|---|
   | `docker` | Username with password | Docker Hub user and access token |
   | `jenkins` | Secret file | kubeconfig for your cluster |
   | `vortex-secret-key` | Secret text | a long random string (`openssl rand -hex 32`) |
   | `minio-root` | Username with password | MinIO admin user and a password of 8+ characters |

   Jenkins makes the Kubernetes Secret from these, so no password is ever stored in Git.
4. New Item → **Pipeline** → *Pipeline script from SCM* → Git → your GitHub repository URL,
   and tick **GitHub hook trigger for GITScm polling**.
5. In GitHub: repository Settings → Webhooks → add `http://<jenkins-address>/github-webhook/`,
   content type `application/json`, event "Just the push event".
6. Run it once by hand with **Build with Parameters**. After that every `git push` deploys,
   using the default mode, `pvc`. Choose `emptydir` or `minio` in **Build with Parameters**.

Each build tags the image with its build number (`IMAGE:42`) and deploys that exact tag, so
an older build can be rolled back with `kubectl -n vortex rollout undo deployment/vortex`.

The webhook needs an address GitHub can reach. If Jenkins runs on your own laptop, either use a
tunnel (for example ngrok) or press **Build Now** after each push.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `STORAGE` | `local` | `local` (folder at `DATA_DIR`) or `minio` |
| `DATA_DIR` | `/data` | Where local storage keeps files and accounts — mount the emptyDir/PVC here |
| `STORAGE_VOLUME` | — | `emptyDir` or `pvc`; only shown in the page header |
| `SECRET_KEY` | generated | Signs login tokens. **Set it from a Kubernetes Secret**; if unset with local storage a key is saved in `DATA_DIR` |
| `MAX_UPLOAD_MB` | `200` | Largest upload |
| `USER_QUOTA_MB` | `5120` | Most one user can store in total (5 GB). Uploads past it get `413 Storage full` |
| `TOKEN_MAX_AGE` | `604800` | Seconds a login stays valid (7 days) |
| `MINIO_ENDPOINT` / `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` / `MINIO_BUCKET` / `MINIO_SECURE` | `minio:9000` / — / — / `uploads` / `false` | MinIO connection when `STORAGE=minio` |
| `POD_NAME` | hostname | Shown in the page header; the pod name in Kubernetes |

## API

All file routes need `Authorization: Bearer <token>` and only ever touch the signed-in user's files.

| Method | Path | Body / result |
|---|---|---|
| GET | `/health` | `{status, pod, storage, volume, quota}` (quota = bytes each user may store) |
| POST | `/auth/register` | `{username, password}` → `201 {username, token}`, `409` if the name is taken |
| POST | `/auth/login` | `{username, password}` → `{username, token}`, `401` if wrong |
| GET | `/auth/me` | `{username}` |
| DELETE | `/auth/me` | `{password}` → deletes all your files and your account; `403` if the password is wrong |
| GET | `/files` | `[{name, size}]` |
| POST | `/upload` | multipart field `file` → `201 {uploaded, size}`, `413` if the file is too big or the user's 5 GB is full |
| GET | `/download/<name>` | the file, as an attachment |
| DELETE | `/files/<name>` | `204`, or `404` |

Errors are JSON: `{"error": "message"}`.

## How data is stored

- Local: `DATA_DIR/files/<user>/<file>` and `DATA_DIR/users.json` (passwords hashed with scrypt).
- MinIO: objects `files/<user>/<file>` and `_system/users.json` in the bucket.

Accounts are stored next to the files on purpose: on an **emptyDir** volume, deleting the pod
loses the accounts too, and users are signed out with "Account not found on this server". On a **PVC** or **MinIO** they survive.

## Notes

- Runs one gunicorn worker with 8 threads, so the in-process locks cover every request.
  With several replicas on MinIO, two sign-ups at the same instant could race — a real database would fix that.
- Use HTTPS (an Ingress with TLS) anywhere other than your own machine: passwords are sent in the login request.
- A ReadWriteOnce PVC needs `replicas: 1` and `strategy: Recreate` (the manifests use both).
- The official `minio/minio` images are no longer published, so `k8s/minio/` uses
  `pgsty/minio`, the community-maintained build of the same server.
