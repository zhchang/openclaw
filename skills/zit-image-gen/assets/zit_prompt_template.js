export default {
    prompt: {
      '3': {
        inputs: {
          seed: 517913716627695,
          steps: 9,
          cfg: 1,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: 1,
          model: ['28', 0],
          positive: ['6', 0],
          negative: ['7', 0],
          latent_image: ['13', 0]
        },
        class_type: 'KSampler',
        _meta: { title: 'KSampler' }
      },
      '6': {
        inputs: {
          text: '',
          clip: ['18', 0]
        },
        class_type: 'CLIPTextEncode',
        _meta: { title: 'CLIP Text Encode (Positive Prompt)' }
      },
      '7': {
        inputs: {
          text: '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走',
          clip: ['18', 0]
        },
        class_type: 'CLIPTextEncode',
        _meta: { title: 'CLIP Text Encode (Negative Prompt)' }
      },
      '8': {
        inputs: {
          samples: ['3', 0],
          vae: ['17', 0]
        },
        class_type: 'VAEDecode',
        _meta: { title: 'VAE Decode' }
      },
      '9': {
        inputs: {
          filename_prefix: '2025-12-08-5',
          images: ['8', 0]
        },
        class_type: 'SaveImage',
        _meta: { title: 'Save Image' }
      },
      '13': {
        inputs: {
          width: 832,
          height: 1216,
          batch_size: 1
        },
        class_type: 'EmptySD3LatentImage',
        _meta: { title: 'EmptySD3LatentImage' }
      },
      '17': {
        inputs: {
          vae_name: 'diffusion_pytorch_model.safetensors'
        },
        class_type: 'VAELoader',
        _meta: { title: 'Load VAE' }
      },
      '18': {
        inputs: {
          clip_name: 'qwen_3_4b.safetensors',
          type: 'lumina2',
          device: 'default'
        },
        class_type: 'CLIPLoader',
        _meta: { title: 'Load CLIP' }
      },
      '28': {
        inputs: {
          ckpt_name: 'zImage_turbo.safetensors'
        },
        class_type: 'CheckpointLoaderSimple',
        _meta: { title: 'Load Checkpoint' }
      }
    }
  }
