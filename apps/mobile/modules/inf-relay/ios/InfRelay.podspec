Pod::Spec.new do |s|
  s.name = 'InfRelay'
  s.version = '0.1.0'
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
end
