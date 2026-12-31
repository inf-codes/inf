Pod::Spec.new do |s|
  s.name = 'InfRelay'
  s.version = '1.2.0'
  s.summary = 'Local device transport'
  s.homepage = 'https://inf.codes'
  s.license = 'Proprietary'
  s.author = 'inf.codes'
  s.source = { :git => '' }
  s.platform = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{swift,h}'
  s.vendored_libraries = 'libinf_transport.a'
  s.frameworks = 'Security', 'SystemConfiguration'
  # Older SDKs still use the standard safe area and keyboard guide.
  sdk = Pod::Executable.execute_command('xcrun', %w[--sdk iphoneos --show-sdk-version]).strip
  if Gem::Version.new(sdk) >= Gem::Version.new('27.2')
    s.pod_target_xcconfig = { 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) INF_VERTICAL_BAR' }
  end
end
