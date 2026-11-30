// VORTEX Android app: Jenkins pipeline
//
//   GitHub push -> Checkout -> Test -> Build APK -> Release (GitHub Releases)
//
// Everything runs inside Docker (see mobile/Dockerfile), so the Jenkins machine needs only Docker.
// Add these in Manage Jenkins -> Credentials (the IDs must match):
//   vortex-keystore            Secret file   the app's signing key (vortex-release.jks)
//   vortex-keystore-password   Secret text   its password
//   github-token               Secret text   GitHub token allowed to create releases in this repository
//
// Keep the signing key safe and never change it: phones only accept updates signed with the same key.

pipeline {
    agent any

    triggers {
        githubPush()   // runs when GitHub's webhook calls http://<jenkins>/github-webhook/ (the job also polls every minute)
    }

    environment {
        REPO = 'vivek1234-byte/FileUpload_Service'   // where the app is released
        TAG  = "app-v1.0.${env.BUILD_NUMBER}"
    }

    options {
        timeout(time: 40, unit: 'MINUTES')   // the first build downloads the Android SDK
        buildDiscarder(logRotator(numToKeepStr: '10'))
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Test') {
            steps {
                // Runs the app's tests inside Docker (the "test" stage of mobile/Dockerfile).
                sh 'docker build --target test mobile'
            }
        }

        stage('Build APK') {
            steps {
                withCredentials([file(credentialsId: 'vortex-keystore', variable: 'KEYSTORE'),
                                 string(credentialsId: 'vortex-keystore-password', variable: 'KEYSTORE_PASSWORD')]) {
                    sh '''
                        rm -rf mobile/out
                        # The key and password go in as build secrets, never into the image or the log.
                        docker build --target apk --output mobile/out \
                          --build-arg VERSION_CODE=$BUILD_NUMBER \
                          --secret id=keystore,src=$KEYSTORE \
                          --secret id=keystore_password,env=KEYSTORE_PASSWORD \
                          mobile
                        ls -l mobile/out/vortex.apk
                    '''
                }
                archiveArtifacts artifacts: 'mobile/out/vortex.apk', fingerprint: true
            }
        }

        stage('Release') {
            steps {
                withCredentials([string(credentialsId: 'github-token', variable: 'GITHUB_TOKEN')]) {
                    sh '''
                        # 1. Create the release (tag app-v1.0.<build> on this commit)
                        python3 - > release.json <<'EOF'
import json, os
print(json.dumps({
    "tag_name": os.environ["TAG"],
    "target_commitish": os.environ["GIT_COMMIT"],
    "name": "VORTEX " + os.environ["TAG"][len("app-v"):],
    "body": "VORTEX Android app, Jenkins build " + os.environ["BUILD_NUMBER"] + ".\\n\\n"
            "Install: on your Android phone open this page, tap vortex.apk, then Open -> Install "
            "(allow installing from your browser if asked). Installing over an older version keeps your files.",
    "make_latest": "true",
}))
EOF
                        curl -sS --fail-with-body -X POST \
                          -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
                          "https://api.github.com/repos/$REPO/releases" -d @release.json > created.json
                        RELEASE_ID=$(python3 -c 'import json; print(json.load(open("created.json"))["id"])')

                        # 2. Attach the .apk to it
                        curl -sS --fail-with-body -X POST \
                          -H "Authorization: Bearer $GITHUB_TOKEN" -H "Content-Type: application/vnd.android.package-archive" \
                          --data-binary @mobile/out/vortex.apk \
                          "https://uploads.github.com/repos/$REPO/releases/$RELEASE_ID/assets?name=vortex.apk" > /dev/null
                        rm -f release.json created.json
                    '''
                }
            }
        }
    }

    post {
        success {
            echo "Released ${env.TAG}: https://github.com/${env.REPO}/releases/latest (open it on your Android phone and install vortex.apk)"
        }
        failure {
            echo 'Pipeline failed: open the red stage above to see why.'
        }
    }
}
