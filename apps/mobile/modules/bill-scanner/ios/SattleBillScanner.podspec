# A local Expo module: autolinking finds it under apps/mobile/modules/, so it survives
# `expo prebuild` regenerating ios/. The JS side is src/bill/scanner.native.ts.
Pod::Spec.new do |s|
  s.name           = 'SattleBillScanner'
  s.version        = '1.0.0'
  s.summary        = 'Scans a paper bill and reads the words on it, on the phone'
  s.author         = ''
  s.homepage       = 'https://sattle.tech'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
