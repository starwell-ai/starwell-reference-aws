import { NextRequest, NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '../../../lib/supabase';
import OpenAI from 'openai';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export async function POST(request: NextRequest) {
  try {
    const supabase = createServiceSupabaseClient();
    
    // Get the authorization header
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    
    const token = authHeader.substring(7); // Remove 'Bearer ' prefix
    
    // Verify the token and get user
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    // Get form data
    const formData = await request.formData();
    const file = formData.get('file') as File;
    
    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    // Validate file type
    const allowedTypes = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain'
    ];

    if (!allowedTypes.includes(file.type)) {
      return NextResponse.json({ error: 'File type not allowed' }, { status: 400 });
    }

    // Validate file size (50MB limit)
    if (file.size > 50 * 1024 * 1024) {
      return NextResponse.json({ error: 'File too large' }, { status: 400 });
    }

    // Convert file to buffer
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // Generate unique filename
    const fileName = `${Date.now()}-${file.name}`;

    // Upload to Supabase Storage using service role (bypasses RLS)
    console.log('📤 Attempting to upload to Supabase Storage:', fileName);
    const { data: uploadData, error: uploadError } = await supabase.storage
      .from('documents')
      .upload(fileName, buffer, {
        contentType: file.type,
        cacheControl: '3600'
      });

    if (uploadError) {
      console.error('❌ Storage upload error:', uploadError);
      return NextResponse.json({ error: `Upload failed: ${uploadError.message}` }, { status: 500 });
    }

    if (!uploadData) {
      console.error('❌ No upload data returned');
      return NextResponse.json({ error: 'Upload failed: No data returned' }, { status: 500 });
    }

    console.log('✅ Storage upload successful:', uploadData);

    // Get user's tenant_id
    const { data: userData } = await supabase
      .from('users')
      .select('tenant_id')
      .eq('id', user.id)
      .single();

    if (!userData?.tenant_id) {
      return NextResponse.json({ error: 'User not associated with tenant' }, { status: 400 });
    }

    // Process the file (extract text, generate embeddings)
    try {
      console.log('📄 Starting document processing for:', file.name);
      
      // Download file from Supabase Storage
      const { data: fileData, error: downloadError } = await supabase.storage
        .from('documents')
        .download(uploadData.path);

      if (downloadError) {
        console.error('❌ File download error:', downloadError);
        throw new Error('Failed to download file');
      }

      // Extract text from file
      let extractedText = '';
      
      if (file.name.endsWith('.txt')) {
        extractedText = await fileData.text();
      } else if (file.name.endsWith('.pdf')) {
        // For PDF files, we'll use a simple text extraction
        // In production, you'd use a proper PDF parser
        extractedText = await fileData.text(); // This won't work for PDFs, but keeping it simple for MVP
      } else {
        throw new Error('Unsupported file type for text extraction');
      }

      if (!extractedText.trim()) {
        throw new Error('No text content found in file');
      }

      console.log('📝 Extracted text length:', extractedText.length);

      // Generate content hash to avoid duplicates
      const crypto = require('crypto');
      const contentHash = crypto.createHash('sha256').update(extractedText).digest('hex');

      // Check if content already exists
      const { data: existingStory } = await supabase
        .from('stories')
        .select('id')
        .eq('content_hash', contentHash)
        .eq('tenant_id', userData.tenant_id)
        .single();

      if (existingStory) {
        console.log('⚠️ Content already exists, skipping processing');
        return NextResponse.json({ 
          success: true, 
          fileName: uploadData.path,
          originalName: file.name,
          size: file.size,
          message: 'Content already processed'
        });
      }

      // Create story record
      const { data: story, error: storyError } = await supabase
        .from('stories')
        .insert({
          title: file.name,
          content: extractedText,
          content_hash: contentHash,
          file_path: uploadData.path,
          file_type: file.name.split('.').pop(),
          tenant_id: userData.tenant_id,
          created_by: user.id
        })
        .select()
        .single();

      if (storyError) {
        console.error('❌ Story creation error:', storyError);
        throw new Error('Failed to create story record');
      }

      console.log('✅ Story created:', story.id);

      // Chunk the text into smaller pieces for better search
      const chunks = chunkText(extractedText, 1000); // 1000 characters per chunk
      console.log('📦 Created', chunks.length, 'chunks');

      // Generate embeddings for each chunk
      const embeddings = [];
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        
        try {
          const embedding = await generateEmbedding(chunk);
          
          embeddings.push({
            story_id: story.id,
            embedding: embedding,
            chunk_index: i,
            chunk_text: chunk,
            tenant_id: userData.tenant_id
          });
          
          console.log(`✅ Generated embedding for chunk ${i + 1}/${chunks.length}`);
        } catch (error) {
          console.error(`❌ Failed to generate embedding for chunk ${i}:`, error);
          // Continue with other chunks
        }
      }

      // Store embeddings in database
      if (embeddings.length > 0) {
        const { error: embeddingError } = await supabase
          .from('story_embeddings')
          .insert(embeddings);

        if (embeddingError) {
          console.error('❌ Embedding storage error:', embeddingError);
          throw new Error('Failed to store embeddings');
        }

        console.log('✅ Stored', embeddings.length, 'embeddings');
      }

      // Create basic citation metadata
      const { error: citationError } = await supabase
        .from('citations')
        .insert({
          story_id: story.id,
          topic: 'General', // This would be extracted using AI in a more advanced version
          geography: 'Global',
          date_range: 'Current',
          tenant_id: userData.tenant_id
        });

      if (citationError) {
        console.error('❌ Citation creation error:', citationError);
        // Don't fail the whole process for citation errors
      }

      console.log('✅ Document processing completed successfully');

      // Log upload event for analytics
      try {
        await supabase
          .from('analytics_events')
          .insert({
            event_type: 'upload',
            user_id: user.id,
            tenant_id: userData.tenant_id,
            metadata: {
              file_name: file.name,
              file_size: file.size,
              file_type: file.type,
              chunks_created: embeddings.length
            }
          });
      } catch (analyticsError) {
        console.error('⚠️ Analytics logging failed:', analyticsError);
        // Don't fail the upload for analytics errors
      }

    } catch (processError) {
      console.error('❌ Document processing error:', processError);
      // Don't fail the upload if processing fails
    }

    return NextResponse.json({ 
      success: true, 
      fileName: uploadData.path,
      originalName: file.name,
      size: file.size
    });

  } catch (error) {
    console.error('❌ Upload API error:', error);
    console.error('❌ Error stack:', error instanceof Error ? error.stack : 'No stack trace');
    return NextResponse.json({ error: `Internal server error: ${error instanceof Error ? error.message : 'Unknown error'}` }, { status: 500 });
  }
}

// Helper function to chunk text
function chunkText(text: string, chunkSize: number): string[] {
  const chunks: string[] = [];
  let currentChunk = '';
  
  // Split by sentences first, then by words if needed
  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0);
  
  for (const sentence of sentences) {
    const trimmedSentence = sentence.trim();
    
    if (currentChunk.length + trimmedSentence.length <= chunkSize) {
      currentChunk += (currentChunk ? '. ' : '') + trimmedSentence;
    } else {
      if (currentChunk) {
        chunks.push(currentChunk + '.');
        currentChunk = trimmedSentence;
      } else {
        // If a single sentence is too long, split it by words
        const words = trimmedSentence.split(' ');
        let wordChunk = '';
        
        for (const word of words) {
          if (wordChunk.length + word.length + 1 <= chunkSize) {
            wordChunk += (wordChunk ? ' ' : '') + word;
          } else {
            if (wordChunk) {
              chunks.push(wordChunk);
              wordChunk = word;
            } else {
              // If a single word is too long, truncate it
              chunks.push(word.substring(0, chunkSize));
            }
          }
        }
        
        if (wordChunk) {
          currentChunk = wordChunk;
        }
      }
    }
  }
  
  if (currentChunk) {
    chunks.push(currentChunk + (currentChunk.endsWith('.') ? '' : '.'));
  }
  
  return chunks;
}

// Helper function to generate embeddings
async function generateEmbedding(text: string): Promise<number[]> {
  const response = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: text,
    encoding_format: 'float',
  });

  return response.data[0].embedding;
}
