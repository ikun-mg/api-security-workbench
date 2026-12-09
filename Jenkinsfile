pipeline {
  agent any
  stages {
    stage('Install locked dependencies') {
      steps { pwsh 'corepack npm ci; exit $LASTEXITCODE' }
    }
    stage('Acceptance') {
      steps { pwsh 'corepack npm run verify; exit $LASTEXITCODE' }
    }
  }
}
